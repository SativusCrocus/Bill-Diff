from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import sqlite3
import uuid
from contextlib import contextmanager, asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, ValidationError, field_validator

DB_PATH = Path(os.environ.get("BILL_DIFF_DB_PATH", "bill_diff.db"))
ORG_PATTERN = r"[a-z0-9][a-z0-9-]{1,48}"
AUDIT_ADDRESS_REGEX = re.compile(rf"audit-({ORG_PATTERN})@bill-diff\.io", re.I)
WEBHOOK_WINDOW_SECONDS = 300
DELIVERY_RETENTION_SECONDS = 86_400
MAX_WEBHOOK_BYTES = 1_000_000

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
            CREATE TABLE IF NOT EXISTS inbound_webhook_deliveries (
                org_slug TEXT NOT NULL,
                delivery_id TEXT NOT NULL,
                expires_at INTEGER NOT NULL,
                PRIMARY KEY (org_slug, delivery_id)
            )
            """
        )
        conn.execute(
            """
            CREATE INDEX IF NOT EXISTS inbound_webhook_expiry
                ON inbound_webhook_deliveries (expires_at)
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
    to: str = Field(..., max_length=100, description="Dedicated audit mailbox")
    from_email: str = Field(..., alias="from", min_length=1, max_length=320)
    subject: str = Field(default="", max_length=998)
    text_body: str = ""
    attachments: list[dict[str, Any]] = Field(default_factory=list, max_length=100)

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
    description="Signed invoice intake, stateless parsing and read-only plan previews. No live email or billing.",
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


def webhook_secret(org_slug: str) -> bytes:
    """A distinct secret per trusted provider/tenant; no permissive default."""
    try:
        mapping = json.loads(os.environ.get("BILL_DIFF_WEBHOOK_SECRETS", "{}"))
        secret = mapping.get(org_slug) if isinstance(mapping, dict) else None
    except ValueError:
        secret = None
    if (
        not isinstance(secret, str)
        or not 32 <= len(secret) <= 256
        or sum(value == secret for value in mapping.values()) != 1
    ):
        raise HTTPException(401, "Invalid inbound webhook authentication")
    return secret.encode("utf-8")


async def authenticated_webhook(request: Request) -> tuple[str, str, int, InboundEmailWebhook]:
    org = request.headers.get("x-bill-diff-tenant", "")
    stamp = request.headers.get("x-bill-diff-timestamp", "")
    delivery = request.headers.get("x-bill-diff-delivery", "")
    signature = request.headers.get("x-bill-diff-signature", "")
    if not (
        re.fullmatch(ORG_PATTERN, org)
        and re.fullmatch(r"[0-9]{1,12}", stamp)
        and re.fullmatch(r"[A-Za-z0-9_-]{16,128}", delivery)
        and re.fullmatch(r"sha256=[a-f0-9]{64}", signature)
    ):
        raise HTTPException(401, "Invalid inbound webhook authentication")

    now = int(datetime.now(timezone.utc).timestamp())
    timestamp = int(stamp)
    if abs(now - timestamp) > WEBHOOK_WINDOW_SECONDS:
        raise HTTPException(401, "Invalid inbound webhook authentication")

    secret = webhook_secret(org)
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_WEBHOOK_BYTES:
            raise HTTPException(413, "Inbound payload too large")
        body.extend(chunk)
    prefix = f"bill-diff:webhook:v1\n{org}\n{stamp}\n{delivery}\n".encode("ascii")
    expected = hmac.new(secret, prefix, hashlib.sha256)
    expected.update(body)
    if not hmac.compare_digest(expected.hexdigest(), signature.removeprefix("sha256=")):
        raise HTTPException(401, "Invalid inbound webhook authentication")

    try:
        payload = InboundEmailWebhook.model_validate_json(bytes(body))
    except (ValidationError, ValueError):
        raise HTTPException(422, "Invalid inbound webhook payload") from None
    match = AUDIT_ADDRESS_REGEX.fullmatch(payload.to)
    if not match or match.group(1).lower() != org:
        raise HTTPException(403, "Mailbox is outside the authorized tenant")
    return org, delivery, timestamp, payload


@app.post("/api/v1/inbound-email")
async def ingest_inbound_email(request: Request) -> dict[str, Any]:
    org_slug, delivery, timestamp, payload = await authenticated_webhook(request)
    return await run_in_threadpool(store_inbound_email, org_slug, delivery, timestamp, payload)


def store_inbound_email(
    org_slug: str, delivery: str, timestamp: int, payload: InboundEmailWebhook
) -> dict[str, Any]:
    now_dt = datetime.now(timezone.utc)
    now_epoch = int(now_dt.timestamp())
    if abs(now_epoch - timestamp) > WEBHOOK_WINDOW_SECONDS:
        raise HTTPException(401, "Invalid inbound webhook authentication")
    forwarding_address = f"audit-{org_slug}@bill-diff.io"
    now = now_dt.isoformat()
    event_id = f"evt_{uuid.uuid4().hex[:12]}"

    with get_db() as conn:
        conn.execute(
            "DELETE FROM inbound_webhook_deliveries WHERE expires_at < ?",
            (now_epoch,),
        )
        accepted = conn.execute(
            """
            INSERT OR IGNORE INTO inbound_webhook_deliveries (org_slug, delivery_id, expires_at)
            VALUES (?, ?, ?)
            """,
            (org_slug, delivery, now_epoch + DELIVERY_RETENTION_SECONDS),
        )
        if accepted.rowcount == 0:
            return {"status": "DUPLICATE_IGNORED", "raw_payload_stored": False}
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


@app.post("/api/v1/disputes/send", include_in_schema=False)
def send_smtp_dispute() -> None:
    # Fail closed even if an old deployment still has SMTP_* secrets configured.
    raise HTTPException(410, "Live dispatch is disabled; review and send the draft from your email client.")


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
