"""Exercise the same source coordinates in the reader, local search, and guided index."""

import uuid

import pymupdf
import pytest

from precisionpdf_mcp.guided_index import build_guided_index, build_search_index
from precisionpdf_mcp.reader_bridge import read_learning_page


@pytest.mark.parametrize("sentence,offset,rotation", [
    ("La cosecha aumentó un 8% en abril.", 0, 0),
    ("Verify x != 0 before division.", 1, 90),
    ("Temperature: -13 degrees at noon.", 2, 0),
    ("Payment is due on receipt.", 3, 0),
])
def test_passage_survives_document_changes(tmp_path, sentence, offset, rotation):
    name = uuid.uuid4().hex + ".pdf"
    with pymupdf.open() as doc:
        for _ in range(offset):
            doc.new_page().insert_text((32, 100), "Earlier material.")
        page = doc.new_page(width=700, height=420)
        page.insert_text((32, 100), sentence, fontsize=16)
        page.insert_text((390, 100), "A separate column.")
        page.set_rotation(rotation)
        doc.save(tmp_path / name)

    number = offset + 1
    displayed = read_learning_page(tmp_path, name, number)
    local = build_search_index(tmp_path, name)
    guide = build_guided_index(tmp_path, name)
    assert displayed["sha256"] == local["sha256"] == guide["sha256"]
    passage = next(item for item in guide["excerpts"] if item["text"] == sentence)
    assert passage["page"] == number
    span = slice(passage["start_word"], passage["end_word"] + 1)
    assert " ".join(w[4] for w in displayed["words"][span]) == sentence
    assert " ".join(w[0] for w in local["word_pages"][offset][span]) == sentence
