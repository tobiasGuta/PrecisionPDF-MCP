"""A highlight must preserve the signs and operators in the source passage."""

import pymupdf
import pytest

from precisionpdf_mcp.core import AnnotationError, PDFWorkspace, _tokens


@pytest.mark.parametrize(("source", "wrong"), [
    ("Offset: -32 bytes", "Offset: +32 bytes"),
    ("Offset: -32 bytes", "Offset: 32 bytes"),
    ("Use C++ for this project.", "Use C for this project"),
    ("if (x != 0)", "if (x == 0)"),
    ("if (x != 0)", "if (x 0)"),
    ("x<=10", "x>=10"),
    ("Rate: 2.5%", "Rate: 2.5"),
    ("Dose: 2.5 mg", "Dose: 2 5 mg"),
    ("Read user_id", "Read user id"),
])
def test_symbol_sensitive_proposal_and_save(tmp_path, source, wrong):
    with pymupdf.open() as doc:
        doc.new_page().insert_text((50, 90), source)
        doc.save(tmp_path / "input.pdf")

    workspace = PDFWorkspace(tmp_path)
    with pytest.raises(AnnotationError, match="No exact"):
        workspace.propose("input.pdf", 1, wrong)

    proposal = workspace.propose("input.pdf", 1, source)
    assert proposal["matched_words"] == source
    fingerprint = proposal["fingerprint"]
    output = "output-annotated.pdf"
    with pytest.raises(AnnotationError, match="No exact"):
        workspace.apply("input.pdf", output, 1, wrong, fingerprint)
    assert not (tmp_path / output).exists()

    workspace.apply("input.pdf", output, 1, source, fingerprint)
    assert workspace.annotations(output)["annotations"][0]["content"] == f"PrecisionPDF: {source}"


def test_minus_and_prose_normalization():
    assert _tokens("−32") == _tokens("-32") != _tokens("32")
    assert _tokens("The reader’s well‐known ex\u00adample.") == _tokens("the reader's well-known example")
    assert _tokens("if (x ≠ 0)") != _tokens("if (x = 0)")


def test_similar_lines_choose_only_the_correct_rectangle(tmp_path):
    with pymupdf.open() as doc:
        page = doc.new_page()
        page.insert_text((50, 80), "Use C.")
        page.insert_text((50, 120), "Use C++.")
        doc.save(tmp_path / "book.pdf")

    workspace = PDFWorkspace(tmp_path)
    proposal = workspace.propose("book.pdf", 1, "Use C++")
    assert proposal["match_count"] == 1
    assert proposal["matched_words"] == "Use C++."
    assert proposal["rectangles"][0][1] > 90
