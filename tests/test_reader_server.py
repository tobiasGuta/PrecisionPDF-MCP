import asyncio

import pymupdf
import pytest

from precisionpdf_mcp.core import AnnotationError
from precisionpdf_mcp.reader_server import reader, read_pdf_page, search_pdf


def test_reader_only_registers_read_tools():
    tools = asyncio.run(reader.list_tools())
    assert {tool.name for tool in tools} == {"list_pdfs", "read_pdf_page", "search_pdf"}


def test_reader_search_coverage_and_scope(tmp_path, monkeypatch):
    monkeypatch.setenv("PRECISIONPDF_ROOT", str(tmp_path))
    with pymupdf.open() as doc:
        for text in ["Use C++. Offset: -32 bytes", "", "Use C++. Offset: +32 bytes"]:
            page = doc.new_page()
            if text:
                page.insert_text((50, 60), text)
        doc.save(tmp_path / "notes.pdf")
    result = search_pdf("notes.pdf", "use C++", 1)
    assert result["match_count"] == 2 and result["truncated"]
    assert result["skipped_pages"] == [2]
    assert result["matches"][0]["quote"] == "Use C++."
    assert result["fingerprint"] == read_pdf_page("notes.pdf")["fingerprint"]
    assert search_pdf("notes.pdf", "Use C")["match_count"] == 0
    assert search_pdf("notes.pdf", "+32 bytes")["matches"][0]["page"] == 3
    with pytest.raises(AnnotationError):
        search_pdf("../outside.pdf", "bytes")
    with pytest.raises(AnnotationError):
        search_pdf("notes.pdf", "   ")
