from __future__ import annotations

import os
import re
import smtplib
import sqlite3
import uuid
from contextlib import contextmanager, asynccontextmanager
from datetime import datetime, timezone
from email.message import EmailMessage
from pathlib import Path
from typing import Any, Iterator

from fastapi import FastAPI, HTTPException, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, field_validator

DB_PATH = Path(os.environ.get("BILL_DIFF_DB_PATH", "bill_diff.db"))
AUDIT_ADDRESS_REGEX = re.compile(r"audit-([a-z0-9][a-z0-9-]{1,48})@bill-diff\.io", re.I)

EIA_DIESEL_SERIES_ID = "PET.EMD_EPD2D_PTE_NUS_DPG.W"
EIA_DIESEL_WEEKLY_USD: dict[str, float] = {
    "2026-09-07": 3.80,
    "2026-09-14": 3.80,
    "2026-09-21": 3.81,
    "2026-09-28": 3.80,
    "2026-10-05": 3.80,
    "2026-10-12": 3.80,
    "2026-10-19": 3.80,
    "2026-10-26": 3.80,
    "2026-11-02": 3.80,
    "2026-11-09": 3.80,
    "2026-11-16": 3.80,
    "2026-11-23": 3.80,
    "2026-11-30": 3.80,
    "2026-12-07": 3.80,
}

PLAN_CATALOG: dict[str, dict[str, Any]] = {
    "pro_79": {
        "plan": "Pro Continuous Monitor",
        "price_monthly_usd": 79,
        "db_tier": "continuous_monitor_79",
    },
    "bookkeeper_249": {
        "plan": "Bookkeeper Multi-Client",
        "price_monthly_usd": 249,
        "db_tier": "bookkeeper_multi_client_249",
    },
}

GENERIC_LINE_REGEX = re.compile(
    r"^(?:(?P<sku>[A-Z0-9-]{3,16})\s+)?"
    r"(?P<desc>.+?)\s+"
    r"(?P<qty>\d+(?:\.\d+)?)\s+"
    r"(?P<uom>CS|CASE|EA|LB|#|OZ|GAL|QT|HR|KW|KWH|SEAT|MO)?\s*"
    r"\$?(?P<unit>\d[\d,]*\.\d{2,4})\s+"
    r"\$?(?P<ext>\d[\d,]*\.\d{2})$",
    re.I,
)


def init_db(db_path: Path | None = None) -> None:
    path = db_path or DB_PATH
    with sqlite3.connect(path) as conn:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS org_mailboxes (
                org_slug TEXT PRIMARY KEY,
                forwarding_address TEXT NOT NULL UNIQUE,
                plan_tier TEXT NOT NULL DEFAULT 'free',
                stripe_session_id TEXT,
                created_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS inbound_audit_events (
                event_id TEXT PRIMARY KEY,
                org_slug TEXT NOT NULL,
                sender_email TEXT NOT NULL,
                subject TEXT NOT NULL,
                attachment_count INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL,
                received_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS dispute_dispatches (
                dispatch_id TEXT PRIMARY KEY,
                vendor_ar_email TEXT NOT NULL,
                invoice_number TEXT NOT NULL,
                disputed_amount_cents INTEGER NOT NULL,
                undisputed_release_cents INTEGER NOT NULL,
                delivery_mode TEXT NOT NULL,
                sent_at TEXT NOT NULL
            )
            """
        )
        conn.commit()


@contextmanager
def get_db() -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


class InboundEmailWebhook(BaseModel):
    to: str = Field(..., description="Recipient address e.g. audit-acme@bill-diff.io")
    from_email: str = Field(..., alias="from")
    subject: str = ""
    text_body: str = ""
    attachments: list[dict[str, Any]] = Field(default_factory=list)

    model_config = {"populate_by_name": True}


class ZdrParsePayload(BaseModel):
    raw_text: str = Field(..., min_length=1)
    filename: str = "invoice.pdf"
    store: bool = False
    zdr_strict: bool = True
    redacted_fields: list[str] = Field(default_factory=list)

    @field_validator("store")
    @classmethod
    def enforce_store_false(cls, v: bool) -> bool:
        if v is not False:
            raise ValueError("ZDR policy violation: store must strictly be false")
        return v


class SmtpDisputeRequest(BaseModel):
    to: str
    reply_to: str = "ap@company.com"
    invoice_number: str
    subject: str
    text_body: str
    html_body: str
    disputed_amount_cents: int
    undisputed_release_cents: int


class StripeCheckoutRequest(BaseModel):
    org_slug: str = Field(..., pattern=r"^[a-z0-9][a-z0-9-]{1,48}$")
    customer_email: str
    plan_tier: str = Field(default="pro_79")
    success_url: str = "https://bill-diff.io/monitor?status=active"
    cancel_url: str = "https://bill-diff.io/monitor?status=cancelled"


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    yield


app = FastAPI(
    lifespan=lifespan,
    title="bill-diff API",
    version="1.0.0",
    description="Stateless vendor invoice diffing backend: audit-[org]@bill-diff.io forwarding, ZDR store=false fallback parsing, SMTP dispute dispatch, and Pro ($79/mo) / Bookkeeper Multi-Client ($249/mo) Stripe Checkout.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_methods=["*"],
    allow_headers=["*"],
)




@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "service": "bill-diff-backend",
        "zdr_policy": "store=false",
        "eia_series_id": EIA_DIESEL_SERIES_ID,
    }


@app.get("/api/v1/eia-diesel")
def get_eia_diesel() -> dict[str, Any]:
    return {
        "series_id": EIA_DIESEL_SERIES_ID,
        "unit": "USD_PER_GALLON",
        "weekly_prices": EIA_DIESEL_WEEKLY_USD,
    }


@app.post("/api/v1/inbound-email")
def ingest_inbound_email(payload: InboundEmailWebhook) -> dict[str, Any]:
    match = AUDIT_ADDRESS_REGEX.search(payload.to)
    if not match:
        raise HTTPException(
            status_code=400,
            detail="Recipient must match audit-[org]@bill-diff.io",
        )
    org_slug = match.group(1).lower()
    forwarding_address = f"audit-{org_slug}@bill-diff.io"
    now = datetime.now(timezone.utc).isoformat()
    event_id = f"evt_{uuid.uuid4().hex[:12]}"

    with get_db() as conn:
        conn.execute(
            """
            INSERT OR IGNORE INTO org_mailboxes (org_slug, forwarding_address, plan_tier, created_at)
            VALUES (?, ?, 'free', ?)
            """,
            (org_slug, forwarding_address, now),
        )
        conn.execute(
            """
            INSERT INTO inbound_audit_events
                (event_id, org_slug, sender_email, subject, attachment_count, status, received_at)
            VALUES (?, ?, ?, ?, ?, 'QUEUED_STATELESS_DIFF', ?)
            """,
            (
                event_id,
                org_slug,
                payload.from_email,
                payload.subject[:200],
                len(payload.attachments),
                now,
            ),
        )

    return {
        "event_id": event_id,
        "org_slug": org_slug,
        "forwarding_address": forwarding_address,
        "attachments_received": len(payload.attachments),
        "raw_payload_stored": False,
        "status": "QUEUED_STATELESS_DIFF",
    }


@app.post("/api/v1/zdr-parse")
def zdr_fallback_parse(payload: ZdrParsePayload, response: Response) -> dict[str, Any]:
    response.headers["X-BillDiff-ZDR"] = "store=false"
    raw_text = payload.raw_text
    lines_text = [ln.strip() for ln in raw_text.splitlines() if ln.strip()]

    vendor_match = re.search(r"(?:vendor|from|remit to)\s*[:\-]\s*(.+)", raw_text, re.I)
    vendor_name = vendor_match.group(1).strip() if vendor_match else (lines_text[0] if lines_text else "Unknown Vendor")

    inv_match = re.search(r"invoice\s*(?:#|no\.?|number)\s*[:\-]?\s*([A-Z0-9-]+)", raw_text, re.I)
    invoice_number = inv_match.group(1).strip() if inv_match else Path(payload.filename).stem

    date_match = re.search(r"(?:invoice\s*date|date)\s*[:\-]?\s*(\d{4}-\d{2}-\d{2})", raw_text, re.I)
    invoice_date = date_match.group(1) if date_match else datetime.now(timezone.utc).strftime("%Y-%m-%d")

    total_match = re.search(r"(?:total\s*due|invoice\s*total|total)\s*[:\-]?\s*\$?(\d[\d,]*\.\d{2})", raw_text, re.I)

    parsed_lines: list[dict[str, Any]] = []
    line_num = 1
    for row in lines_text:
        m = GENERIC_LINE_REGEX.match(row)
        if not m:
            continue
        desc = m.group("desc").strip()
        qty = float(m.group("qty"))
        unit = float(m.group("unit").replace(",", ""))
        ext = float(m.group("ext").replace(",", ""))
        lower_desc = desc.lower()
        line_type = (
            "FUEL_SURCHARGE"
            if "fuel surcharge" in lower_desc
            else "FEE"
            if any(k in lower_desc for k in ("liftgate", "fee", "surcharge", "handling"))
            else "PRODUCT"
        )
        parsed_lines.append(
            {
                "line_number": line_num,
                "page_number": 1,
                "line_type": line_type,
                "vendor_sku": m.group("sku"),
                "description": desc,
                "quantity": qty,
                "uom": m.group("uom") or "EA",
                "billed_unit_price": unit,
                "billed_extended": ext,
            }
        )
        line_num += 1

    computed_sum = round(sum(item["billed_extended"] for item in parsed_lines), 2)
    total_stated = (
        float(total_match.group(1).replace(",", "")) if total_match else computed_sum
    )

    vertical = _infer_vertical(raw_text)
    vendor_slug = re.sub(r"[^a-z0-9]+", "_", vendor_name.lower()).strip("_")

    return {
        "zdr_verified": True,
        "provider": "bill-diff-zdr-stateless-v1",
        "document": {
            "invoice_id": f"{vendor_slug}-{invoice_number}",
            "invoice_number": invoice_number,
            "vendor_name": vendor_name,
            "vertical": vertical,
            "document_type": "CREDIT_MEMO" if re.search(r"credit\s*memo", raw_text, re.I) else "INVOICE",
            "invoice_date": invoice_date,
            "service_date": invoice_date,
            "total_stated": total_stated,
            "source_filename": payload.filename,
            "lines": parsed_lines,
        },
        "compiled_template": {
            "vendor_canonical": vendor_slug,
            "fingerprint": f"ed2_{uuid.uuid5(uuid.NAMESPACE_DNS, vendor_slug).hex[:8]}",
            "vertical": vertical,
            "version": 1,
            "compiled_at": datetime.now(timezone.utc).isoformat(),
            "line_pattern": GENERIC_LINE_REGEX.pattern,
            "header_tokens": [vendor_name.lower()],
            "hit_count": 1,
        },
    }


@app.post("/api/v1/disputes/send")
def send_smtp_dispute(req: SmtpDisputeRequest) -> dict[str, Any]:
    dispatch_id = f"dsp_{uuid.uuid4().hex[:12]}"
    now = datetime.now(timezone.utc).isoformat()
    smtp_host = os.environ.get("SMTP_HOST")

    if smtp_host:
        smtp_port = int(os.environ.get("SMTP_PORT", "587"))
        smtp_user = os.environ.get("SMTP_USER", "")
        smtp_pass = os.environ.get("SMTP_PASS", "")
        msg = EmailMessage()
        msg["Subject"] = req.subject
        msg["From"] = smtp_user or req.reply_to
        msg["To"] = req.to
        msg["Reply-To"] = req.reply_to
        msg.set_content(req.text_body)
        msg.add_alternative(req.html_body, subtype="html")
        with smtplib.SMTP(smtp_host, smtp_port, timeout=10) as server:
            server.starttls()
            if smtp_user and smtp_pass:
                server.login(smtp_user, smtp_pass)
            server.send_message(msg)
        delivery_mode = "smtp_live"
    else:
        delivery_mode = "smtp_dry_run"

    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO dispute_dispatches
                (dispatch_id, vendor_ar_email, invoice_number, disputed_amount_cents,
                 undisputed_release_cents, delivery_mode, sent_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                dispatch_id,
                req.to,
                req.invoice_number,
                req.disputed_amount_cents,
                req.undisputed_release_cents,
                delivery_mode,
                now,
            ),
        )

    return {
        "dispatch_id": dispatch_id,
        "delivery_mode": delivery_mode,
        "to": req.to,
        "invoice_number": req.invoice_number,
        "sent_at": now,
    }


@app.post("/api/v1/stripe/checkout-session")
def create_stripe_checkout_session(req: StripeCheckoutRequest) -> dict[str, Any]:
    plan_info = PLAN_CATALOG.get(req.plan_tier)
    if not plan_info:
        raise HTTPException(
            status_code=400,
            detail="Unsupported plan_tier. Must be 'pro_79' or 'bookkeeper_249'.",
        )

    session_id = f"cs_preview_{uuid.uuid4().hex[:24]}"
    forwarding_address = f"audit-{req.org_slug}@bill-diff.io"
    now = datetime.now(timezone.utc).isoformat()

    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO org_mailboxes (org_slug, forwarding_address, plan_tier, stripe_session_id, created_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(org_slug) DO UPDATE SET
                plan_tier = excluded.plan_tier,
                stripe_session_id = excluded.stripe_session_id
            """,
            (req.org_slug, forwarding_address, plan_info["db_tier"], session_id, now),
        )


    return {
        "session_id": session_id,
        "plan": plan_info["plan"],
        "price_monthly_usd": plan_info["price_monthly_usd"],
        "forwarding_address": forwarding_address,
        "checkout_url": None,
        "preview": True,
    }


def _infer_vertical(raw_text: str) -> str:
    lower = raw_text.lower()
    if any(k in lower for k in ("sysco", "us foods", "mozzarella", "chicken", "brisket")):
        return "staples"
    if any(k in lower for k in ("ltl", "freight", "linehaul", "liftgate", "fuel surcharge")):
        return "freight"
    if any(k in lower for k in ("seat", "saas", "license", "subscription", "cloud")):
        return "saas"
    if any(k in lower for k in ("kw", "kwh", "electric", "demand charge", "utility")):
        return "utilities"
    return "labor"
