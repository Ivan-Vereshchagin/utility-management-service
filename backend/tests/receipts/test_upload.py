import pytest

from app import receipts


@pytest.mark.parametrize("headers", [
    {}, {"Authorization": "Bearer invalid-token"}, {"Authorization": "Basic invalid-token"},
])
def test_unauthorized_upload_is_rejected_before_pdf_processing(client, pdf_bytes, monkeypatch, headers):
    def unexpected_reader(*args, **kwargs):
        pytest.fail("Неавторизованный запрос не должен обрабатывать PDF")

    monkeypatch.setattr(receipts, "PdfReader", unexpected_reader)
    response = client.post("/receipts/inspect-pdf", files={"file": ("sample.pdf", pdf_bytes(), "application/pdf")}, headers=headers)
    assert response.status_code == 401
    assert response.headers["www-authenticate"] == "Bearer"


@pytest.mark.parametrize("request_data", [
    {}, {"json": {}}, {"data": {"file": "not-an-upload"}},
    {"files": {"document": ("sample.pdf", b"%PDF-", "application/pdf")}},
])
def test_file_field_is_required_and_must_be_upload(authorized_client, request_data):
    response = authorized_client.post("/receipts/inspect-pdf", **request_data)
    assert response.status_code == 422
    assert any(item["loc"] == ["body", "file"] for item in response.json()["detail"])


@pytest.mark.parametrize("body", [b"", b"ordinary text", b"\x89PNG\r\n\x1a\n"])
def test_pdf_filename_and_mime_do_not_make_other_content_valid(authorized_client, body):
    response = authorized_client.post("/receipts/inspect-pdf", files={"file": ("sample.pdf", body, "application/pdf")})
    assert response.status_code == 422
    assert response.json()["detail"] == "Загрузите PDF-файл"


def test_damaged_pdf_returns_readable_error(authorized_client):
    response = authorized_client.post("/receipts/inspect-pdf", files={"file": ("broken.pdf", b"%PDF-1.7\nbroken", "application/pdf")})
    assert response.status_code == 422
    assert response.json()["detail"] == "Не удалось прочитать PDF"


@pytest.mark.parametrize("page_count", [0, 11])
def test_empty_document_and_excessive_page_count_are_rejected(authorized_client, pdf_bytes, page_count):
    response = authorized_client.post("/receipts/inspect-pdf", files={"file": ("sample.pdf", pdf_bytes(page_count=page_count), "application/pdf")})
    assert response.status_code == 422
    assert "от 1 до 10 страниц" in response.json()["detail"]


def test_password_protected_document_is_rejected(authorized_client, pdf_bytes):
    response = authorized_client.post("/receipts/inspect-pdf", files={"file": ("locked.pdf", pdf_bytes(password="test-only-password"), "application/pdf")})
    assert response.status_code == 422
    assert response.json()["detail"] == "PDF защищён паролем"


def test_file_larger_than_limit_is_rejected_before_reading_pdf(authorized_client, monkeypatch):
    def unexpected_reader(*args, **kwargs):
        pytest.fail("Слишком большой файл не должен передаваться PDF-парсеру")

    monkeypatch.setattr(receipts, "PdfReader", unexpected_reader)
    content = b"%PDF-" + b"x" * (receipts.MAX_FILE_BYTES - 4)
    response = authorized_client.post("/receipts/inspect-pdf", files={"file": ("large.pdf", content, "application/pdf")})
    assert response.status_code == 413
    assert response.json()["detail"] == "PDF больше 10 МБ"


def test_valid_pdf_at_exact_size_limit_is_accepted(authorized_client, pdf_bytes):
    padding = receipts.MAX_FILE_BYTES - len(pdf_bytes([("Invoice", 100, 500)], padding=1)) + 1
    for _ in range(3):
        content = pdf_bytes([("Invoice", 100, 500)], padding=padding)
        difference = receipts.MAX_FILE_BYTES - len(content)
        if difference == 0:
            break
        padding += difference
    assert len(content) == receipts.MAX_FILE_BYTES
    response = authorized_client.post("/receipts/inspect-pdf", files={"file": ("sample.pdf", content, "application/pdf")})
    assert response.status_code == 200
    assert response.json()["status"] == "text_found"


@pytest.mark.parametrize(("filename", "mime"), [
    ("квитанция.pdf", "application/pdf"), ("document.bin", "application/octet-stream"),
])
def test_embedded_text_is_returned_without_ocr(authorized_client, pdf_bytes, filename, mime):
    content = pdf_bytes([("Invoice 2026", 100, 500)])
    response = authorized_client.post("/receipts/inspect-pdf", files={"file": (filename, content, mime)})
    assert response.status_code == 200
    body = response.json()
    assert body["filename"] == filename
    assert body["page_count"] == 1
    assert body["pages"][0]["number"] == 1
    assert body["pages"][0]["source"] == "embedded"
    assert body["pages"][0]["rotation"] == 0
    assert "Invoice 2026" in body["pages"][0]["text"]
    assert body["status"] == "text_found"
    assert body["truncated"] is False
    assert body["timings_ms"]["recognition"] == 0
    assert all(value >= 0 for value in body["timings_ms"].values())
    assert body["parsed"]["total_amount"] is None
    assert set(body["parsed"]["category_totals"].values()) == {"0.00"}


@pytest.mark.parametrize("page_count", [1, 10])
def test_supported_page_counts_keep_page_numbers(authorized_client, pdf_bytes, page_count):
    response = authorized_client.post("/receipts/inspect-pdf", files={"file": ("sample.pdf", pdf_bytes([("Invoice", 100, 500)], page_count=page_count), "application/pdf")})
    assert response.status_code == 200
    body = response.json()
    assert body["page_count"] == page_count
    assert [page["number"] for page in body["pages"]] == list(range(1, page_count + 1))
