import hashlib
import hmac
import json
import secrets
import sqlite3
import time
from pathlib import Path
from unittest.mock import patch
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


def test_inbound_email_requires_authenticated_tenant_and_deduplicates(
    client: TestClient, monkeypatch
):
    tenant = "harbor-bistro"
    secret = secrets.token_hex(32)
    stamp = str(int(time.time()))
    delivery = "synthetic_delivery_001"
    payload = {
        "to": "audit-harbor-bistro@bill-diff.io",
        "from": "billing@vendor.example",
        "subject": "Invoice SAMPLE-001",
        "attachments": [{"filename": "sample.pdf", "content_type": "application/pdf"}],
    }
    path = "/api/v1/inbound-email"
    monkeypatch.delenv("BILL_DIFF_WEBHOOK_SECRETS", raising=False)
    assert client.post(path, json=payload).status_code == 401
    monkeypatch.setenv("BILL_DIFF_WEBHOOK_SECRETS", json.dumps({tenant: secret}))

    def signed(values, timestamp=stamp):
        body = json.dumps(values).encode()
        prefix = f"bill-diff:webhook:v1\n{tenant}\n{timestamp}\n{delivery}\n".encode()
        sig = hmac.new(secret.encode(), prefix + body, hashlib.sha256).hexdigest()
        return {
            "content": body,
            "headers": {
                "X-Bill-Diff-Tenant": tenant,
                "X-Bill-Diff-Timestamp": timestamp,
                "X-Bill-Diff-Delivery": delivery,
                "X-Bill-Diff-Signature": "sha256=" + sig,
                "Content-Type": "application/json",
            },
        }

    request = signed(payload)
    invalid_signature = request["headers"] | {"X-Bill-Diff-Signature": "sha256=" + "0" * 64}
    assert client.post(path, content=request["content"], headers=invalid_signature).status_code == 401
    assert client.post(path, **signed(payload, str(int(time.time()) - 600))).status_code == 401
    assert client.post(
        path, **signed(payload | {"to": "audit-separate-test-tenant@bill-diff.io"})
    ).status_code == 403
    with sqlite3.connect(backend_main.DB_PATH) as db:
        assert db.execute("SELECT COUNT(*) FROM org_mailboxes").fetchone()[0] == 0
        assert db.execute("SELECT COUNT(*) FROM inbound_audit_events").fetchone()[0] == 0

    res = client.post(path, **request)
    assert res.status_code == 200
    assert res.json()["org_slug"] == tenant
    assert res.json()["forwarding_address"] == "audit-harbor-bistro@bill-diff.io"
    assert res.json()["raw_payload_stored"] is False
    duplicate = client.post(path, **request)
    assert duplicate.status_code == 200
    assert duplicate.json()["status"] == "DUPLICATE_IGNORED"
    with sqlite3.connect(backend_main.DB_PATH) as db:
        assert db.execute("SELECT COUNT(*) FROM inbound_audit_events").fetchone()[0] == 1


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


def test_checkout_preview_is_read_only_even_for_an_existing_org(client: TestClient):
    with sqlite3.connect(backend_main.DB_PATH) as db:
        db.execute(
            "INSERT INTO org_mailboxes VALUES (?, ?, 'free', NULL, 'fixture')",
            ("harbor-bistro", "audit-harbor-bistro@bill-diff.io"),
        )
    for org in ("harbor-bistro", "new-synthetic-org"):
        checkout = client.post(
            "/api/v1/stripe/checkout-session",
            json={"org_slug": org, "customer_email": "owner@customer.example"},
        )
        assert checkout.status_code == 200
        data = checkout.json()
        assert data["price_monthly_usd"] == 79
        assert data["preview"] is True and data["checkout_url"] is None
        assert data["forwarding_address"] == f"audit-{org}@bill-diff.io"
    with sqlite3.connect(backend_main.DB_PATH) as db:
        assert db.execute(
            "SELECT org_slug, plan_tier, stripe_session_id FROM org_mailboxes"
        ).fetchall() == [("harbor-bistro", "free", None)]


def test_legacy_dispute_dispatch_fails_closed(client: TestClient, monkeypatch):
    monkeypatch.setenv("SMTP_HOST", "smtp.fixture.invalid")
    with patch("smtplib.SMTP") as smtp:
        dispute = client.post("/api/v1/disputes/send", json={})
        assert dispute.status_code == 410
        smtp.assert_not_called()
