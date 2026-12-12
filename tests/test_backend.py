from pathlib import Path
import pytest
from fastapi.testclient import TestClient

import backend.main as backend_main


@pytest.fixture()
def client(tmp_path: Path):
    backend_main.DB_PATH = tmp_path / "test_bill_diff.db"
    backend_main.init_db(backend_main.DB_PATH)
    with TestClient(backend_main.app) as c:
        yield c


def test_health_and_eia_diesel(client: TestClient):
    res = client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["zdr_policy"] == "store=false"
    assert body["eia_series_id"] == "PET.EMD_EPD2D_PTE_NUS_DPG.W"

    eia = client.get("/api/v1/eia-diesel")
    assert eia.status_code == 200
    assert eia.json()["series_id"] == "PET.EMD_EPD2D_PTE_NUS_DPG.W"


def test_inbound_email_forwarding(client: TestClient):
    res = client.post(
        "/api/v1/inbound-email",
        json={
            "to": "audit-harbor-bistro@bill-diff.io",
            "from": "billing@sysco.com",
            "subject": "Invoice SYS-90412",
            "attachments": [{"filename": "SYS-90412.pdf", "content_type": "application/pdf"}],
        },
    )
    assert res.status_code == 200
    data = res.json()
    assert data["org_slug"] == "harbor-bistro"
    assert data["forwarding_address"] == "audit-harbor-bistro@bill-diff.io"
    assert data["raw_payload_stored"] is False


def test_zdr_parse_enforces_store_false(client: TestClient):
    bad = client.post(
        "/api/v1/zdr-parse",
        json={"raw_text": "Vendor: Test", "filename": "a.pdf", "store": True},
    )
    assert bad.status_code == 422

    ok = client.post(
        "/api/v1/zdr-parse",
        json={
            "raw_text": (
                "Vendor: Horizon Paper Co\n"
                "Invoice #: HP-5501\n"
                "Invoice Date: 2026-11-15\n"
                "HP-100 Thermal Paper 10 CS $42.00 $420.00\n"
                "Total Due: $420.00"
            ),
            "filename": "hp-5501.pdf",
            "store": False,
            "zdr_strict": True,
        },
    )
    assert ok.status_code == 200
    assert ok.headers["X-BillDiff-ZDR"] == "store=false"
    body = ok.json()
    assert body["zdr_verified"] is True
    assert body["document"]["invoice_number"] == "HP-5501"
    assert body["document"]["total_stated"] == 420.0


def test_stripe_checkout_and_smtp_dispute(client: TestClient, monkeypatch):
    monkeypatch.delenv("SMTP_HOST", raising=False)
    checkout = client.post(
        "/api/v1/stripe/checkout-session",
        json={"org_slug": "harbor-bistro", "customer_email": "owner@harborbistro.com"},
    )
    assert checkout.status_code == 200
    data = checkout.json()
    assert data["price_monthly_usd"] == 79
    assert data["preview"] is True and data["checkout_url"] is None
    assert data["forwarding_address"] == "audit-harbor-bistro@bill-diff.io"

    dispute = client.post(
        "/api/v1/disputes/send",
        json={
            "to": "ar@sysco.com",
            "invoice_number": "SYS-90412",
            "subject": "Credit Memo Request ($60.00)",
            "text_body": "Please issue credit memo.",
            "html_body": "<p>Please issue credit memo.</p>",
            "disputed_amount_cents": 6000,
            "undisputed_release_cents": 76756,
        },
    )
    assert dispute.status_code == 200
    assert dispute.json()["delivery_mode"] == "smtp_dry_run"
