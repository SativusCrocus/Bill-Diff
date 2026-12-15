import { createRoot } from "react-dom/client";
import { useState, useEffect, useRef, type ReactNode } from "react";
import {
  audit,
  scan,
  link,
  post,
  redeem,
  sid,
  challenge,
  type Receipt,
} from "./client";
import { memo, type Finding } from "../src/diff/shield";
const money = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(
    n / 100,
  );
const guides = [
  [
    "Sysco Shop",
    "Open your order history or invoices. Choose two deliveries from different dates and download each invoice as a PDF.",
  ],
  [
    "US Foods MOXē",
    "Find invoices in your account’s billing history. Open two recent invoices with matching products and save the PDFs.",
  ],
  [
    "Gmail / Outlook",
    "Search Gmail for has:attachment filename:pdf invoice or Outlook for hasattachments:yes invoice. Download two PDFs from the same supplier.",
  ],
];
function Dialog({
  title,
  children,
  close,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current!.showModal();
  }, []);
  return (
    <dialog ref={ref} onCancel={close} aria-label={title}>
      <div className="bar">
        <h2>{title}</h2>
        <button aria-label="Close" onClick={close}>
          ×
        </button>
      </div>
      {children}
    </dialog>
  );
}
function Draft({ f }: { f: Finding }) {
  const [cc, C] = useState(localStorage.getItem("bd.cc") || ""),
    [message, M] = useState(memo([f], sid.slice(-6).toUpperCase(), true)),
    [note, N] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        localStorage.setItem("bd.cc", cc);
        location.href =
          "mailto:?cc=" +
          encodeURIComponent(cc) +
          "&subject=" +
          encodeURIComponent(
            "Invoice review " + f.invoice.replace(/[\r\n]/g, ""),
          ) +
          "&body=" +
          encodeURIComponent(message);
      }}
    >
      <p>
        Confirm the recipient and any outstanding credits in your email client.
      </p>
      <label>
        CC · Bookkeeper email
        <input
          type="email"
          value={cc}
          placeholder="Bookkeeper Email"
          onChange={(e) => C(e.target.value)}
        />
      </label>
      <textarea
        aria-label="Credit memo"
        value={message}
        onChange={(e) => M(e.target.value)}
      />
      <div className="actions">
        <button className="solid">Open email</button>
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(message);
              N("Copied");
            } catch {
              N("Select the text to copy it manually.");
            }
          }}
        >
          Copy
        </button>
        {note}
      </div>
    </form>
  );
}
function Pdf({ rows }: { rows: Finding[] }) {
  const [practice, P] = useState(""),
    [client, C] = useState(""),
    [note, N] = useState("");
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          const bytes = await (
            await import("./report")
          ).savings(rows, practice, client);
          const a = document.createElement("a");
          a.download = "client-savings-audit.pdf";
          a.href = URL.createObjectURL(
            new Blob([new Uint8Array(bytes)], { type: "application/pdf" }),
          );
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 3000);
        } catch {
          N("Could not generate the report.");
        }
      }}
    >
      <label>
        Practice name
        <input
          required
          maxLength={55}
          value={practice}
          onChange={(e) => P(e.target.value)}
        />
      </label>
      <label>
        Client name
        <input
          required
          maxLength={55}
          value={client}
          onChange={(e) => C(e.target.value)}
        />
      </label>
      <button className="solid">Download one-page PDF</button>
      {note}
    </form>
  );
}
function Results({
  r,
  clear,
  simulate,
}: {
  r: Receipt;
  clear: () => void;
  simulate: () => void;
}) {
  const [partner, P] = useState(false),
    [draft, D] = useState<Finding | null>(null),
    [pdf, B] = useState(false);
  const [approved, A] = useState<number[]>([]);
  const paid = ["partner", "pro"].includes(r.plan);
  const url = link(partner);
  return (
    <section id="receipt">
      <div className="bar">
        <span className="kicker">
          {r.publicExample
            ? "Public invoice extracts"
            : r.sample
              ? "Illustrative sample"
              : "Local audit"}{" "}
          · {r.count} invoices
        </span>
        <button onClick={clear}>Clear audit</button>
      </div>
      <h2>Audit receipt</h2>
      <p>{r.rows.length} findings · ranked by dollar variance</p>
      {r.publicExample && (
        <>
          <p>
            Three selected lines per delivery, with redacted identifiers and
            recalculated subtotals. These products differ. No supplier
            overcharge is assumed.
          </p>
          <button onClick={simulate}>Try a simulated price change →</button>
        </>
      )}
      {paid && (
        <h3>{money(r.total!)} flagged for review, including market alerts</h3>
      )}
      {!!r.badges && (
        <p className="ok">✓ Catch-Weight Verified (Net LB) · {r.badges}</p>
      )}
      {r.handwritten && (
        <p className="warn">
          Receiver verification required. Check for handwritten dock edits
          against the delivery slip.
        </p>
      )}
      {!r.rows.length && (
        <p>
          Nothing flagged. Check the extracted rows and source invoices before
          paying.
        </p>
      )}
      {r.rows.map((f, i) => (
        <article className={f.amber ? "amber" : "red"} key={i}>
          <div className="bar">
            <b>
              #{i + 1} ·{" "}
              {f.amber
                ? "Commodity Market Alerts · Verify / Price-Shop"
                : "Hard Billing Errors · Dispute Now"}
            </b>
            {"locked" in f ? (
              <strong>Locked</strong>
            ) : (
              <strong>{money(f.cents)}</strong>
            )}
          </div>
          {"locked" in f ? (
            <p>Item, invoice and amount hidden</p>
          ) : (
            <>
              {!paid && <small>FREE PROOF · FINDING #2</small>}
              <h3>{f.description}</h3>
              <p>
                {f.vendor} · {f.invoice} · {f.sku} ·{" "}
                {f.line ? "Line " + f.line : "Document"}
              </p>
              <p>{f.evidence}</p>
              {paid && f.amber && (
                <label>
                  <input
                    type="checkbox"
                    checked={approved.includes(i)}
                    onChange={(e) =>
                      A(
                        e.target.checked
                          ? [...approved, i]
                          : approved.filter((n) => n !== i),
                      )
                    }
                  />{" "}
                  I checked the agreed price and want to request a review.
                </label>
              )}
              {paid && (
                <button
                  disabled={f.amber && !approved.includes(i)}
                  onClick={() => D(f)}
                >
                  Draft credit memo
                </button>
              )}
            </>
          )}
        </article>
      ))}
      {!paid && r.rows.length > 0 && (
        <div className="offer">
          <h3>Unlock the complete audit</h3>
          <p>
            See every line and prepare credit requests. Verify findings against
            your agreement.
          </p>
          <div className="actions">
            {["Pro · $79/mo", "Bookkeeper Partner · $249/mo"].map((s, i) => (
              <button
                key={s}
                aria-pressed={partner === !!i}
                onClick={() => P(!!i)}
              >
                {s}
              </button>
            ))}
          </div>
          {partner && (
            <p>Includes a one-page white-label Client Savings Audit PDF.</p>
          )}
          {url ? (
            <a className="solid" href={url}>
              Unlock {partner ? "Partner · $249/mo" : "Pro · $79/mo"} →
            </a>
          ) : (
            <p>Checkout unavailable until Stripe is configured.</p>
          )}
        </div>
      )}
      {paid && (
        <button onClick={() => exportRows(r.rows as Finding[])}>
          Export CSV
        </button>
      )}
      {r.plan === "partner" && (
        <button className="solid" onClick={() => B(true)}>
          White-label client PDF
        </button>
      )}
      {draft && (
        <Dialog title="Credit memo review" close={() => D(null)}>
          <Draft f={draft} />
        </Dialog>
      )}
      {pdf && (
        <Dialog title="Client savings audit" close={() => B(false)}>
          <Pdf rows={r.rows as Finding[]} />
        </Dialog>
      )}
    </section>
  );
}
function Archive() {
  const ref = useRef<HTMLVideoElement>(null);
  return (
    <>
      <video
        ref={ref}
        controls
        playsInline
        src={new URL("../docs/Bill-Diff-Walkthrough.mp4", import.meta.url).href}
      />
      <div className="actions">
        {[
          "The price change",
          "Import",
          "Review",
          "Calculation",
          "Draft and export",
          "Architecture",
        ].map((v, i) => (
          <button
            key={v}
            onClick={() => {
              const el = ref.current!;
              el.currentTime = [0, 6, 18, 29, 35, 48][i];
              void el.play();
            }}
          >
            {v}
          </button>
        ))}
      </div>
      <p>
        The original recording shows the earlier interface. Free previews now
        cover two invoices.
      </p>
    </>
  );
}
function exportRows(rows: Finding[]) {
  const fields = [
    "vendor",
    "invoice",
    "sku",
    "description",
    "cents",
    "evidence",
    "baseline",
  ] as const;
  const csv = [
    fields.join(","),
    ...rows.map((f) =>
      fields
        .map((k) => {
          const v = String(f[k] ?? "").replaceAll('"', '""');
          return '"' + (/^[\s]*[=+@-]/.test(v) ? "'" : "") + v + '"';
        })
        .join(","),
    ),
  ].join("\r\n");
  const a = document.createElement("a");
  a.download = "audit.csv";
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}
function App() {
  const [tab, T] = useState(0),
    [busy, L] = useState(true),
    [status, S] = useState(""),
    [r, R] = useState<Receipt | null>(null),
    [files, F] = useState<File[]>([]);
  const [bill, B] = useState<any>(),
    [video, V] = useState(false),
    [prompt, Q] = useState<{
      n: number;
      resolve: (s: string) => void;
      reject: (e: Error) => void;
    }>();
  const box = useRef<HTMLDivElement>(null);
  function consent(n: number) {
    return new Promise<string>((resolve, reject) => Q({ n, resolve, reject }));
  }
  function cancel() {
    prompt?.reject(Error("Rescue declined. No invoice uploaded."));
    Q(undefined);
  }
  async function task(fn: () => Promise<void>) {
    L(true);
    S("");
    try {
      await fn();
    } catch (e) {
      S(e instanceof Error ? e.message : "Try again.");
    } finally {
      L(false);
    }
  }
  useEffect(() => {
    void task(async () => {
      await redeem();
      R(await audit("restore"));
    });
  }, []);
  useEffect(() => {
    if (r)
      document.getElementById("receipt")?.scrollIntoView({ block: "start" });
  }, [r]);
  function start(sample?: "public" | "sample") {
    if (busy) return;
    void task(async () => {
      S("Comparing invoices locally…");
      R(sample ? await audit(sample) : await scan(files, S, consent));
      S("");
      F([]);
    });
  }
  async function billing(action?: string) {
    try {
      const data = await post("billing-portal", { action });
      if (!action) B(data);
      else if (new URL(data.url).origin === "https://billing.stripe.com")
        location.assign(data.url);
      else throw Error("Unexpected billing portal address.");
    } catch (e) {
      B({ error: e instanceof Error ? e.message : "Billing unavailable" });
    }
  }
  return (
    <main>
      <header>
        <span className="brand">
          <i />
          Bill-Diff
        </span>
        {localStorage.getItem("bd.token") && (
          <button onClick={() => billing()}>Manage billing</button>
        )}
      </header>
      <div className="intro">
        <div>
          <h1>
            Stop Paying Silent Vendor <em>Price Increases.</em>
          </h1>
          <button
            disabled={busy}
            className="demo"
            onClick={() => start("public")}
          >
            Try selected lines from two Sysco invoices →
          </button>
          <small className="source">
            Selected lines from public records · Identifiers removed
          </small>
        </div>
        <section
          className="drop"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            if (!busy) F(Array.from(e.dataTransfer.files));
          }}
        >
          <label className="target">
            <svg
              width="140"
              height="103"
              viewBox="0 0 140 103"
              aria-hidden="true"
            >
              <g transform="rotate(-14 61 50)">
                <rect
                  x="30"
                  y="10"
                  width="66"
                  height="80"
                  rx="8"
                  fill="#caef91"
                />
                <path
                  d="M41 27h36m-36 10h20"
                  stroke="#5e9355"
                  strokeWidth="4"
                />
              </g>
              <rect x="52" y="10" width="66" height="84" rx="7" fill="white" />
              <path
                d="M65 29h29M65 41h40M65 53h27M65 70h18"
                stroke="#8ba99c"
                strokeWidth="4"
              />
              <circle cx="109" cy="74" r="22" fill="#cefa89" />
              <path
                d="M109 85V64m-9 9 9-9 9 9"
                stroke="#154539"
                strokeWidth="3"
                fill="none"
              />
            </svg>
            <strong>
              {files.length
                ? files.length + " selected · Change files"
                : "Drop your last two invoices"}
            </strong>
            <span>
              {files.length
                ? files.map((f) => f.name).join(", ")
                : "Browse PDF, CSV or JSON files"}
            </span>
            <input
              type="file"
              aria-label="Choose invoices"
              disabled={busy}
              accept=".pdf,.csv,.json"
              multiple
              onChange={(e) => F(Array.from(e.target.files ?? []))}
            />
          </label>
          {files.length > 0 && (
            <button className="solid" disabled={busy} onClick={() => start()}>
              Scan invoices →
            </button>
          )}
          <p>
            🔒 100% Local Browser Scan — Zero files uploaded to our servers. No
            login required.
          </p>
          <small>Optional cloud rescue requires your consent.</small>
        </section>
      </div>
      <div role="status">{status}</div>
      {r && (
        <Results
          simulate={() => start("sample")}
          key={JSON.stringify(r)}
          r={r}
          clear={() =>
            !busy &&
            task(async () => {
              await audit("delete");
              R(null);
              scrollTo(0, 0);
            })
          }
        />
      )}
      <section className="guide">
        <h2>Where to Grab Your Last 2 PDFs</h2>
        <div className="tabs">
          {guides.map(([name], i) => (
            <button aria-pressed={tab === i} key={name} onClick={() => T(i)}>
              {name}
            </button>
          ))}
        </div>
        <p>{guides[tab][1]}</p>
      </section>
      <footer>
        <a href="/wholesaler-price-creep-checker/" target="_blank" rel="noopener">Compare pack prices</a>
        <span>Invoice audit · USD only</span>
        <button onClick={() => V(true)}>Watch the original walkthrough</button>
      </footer>
      {video && (
        <Dialog title="Original workspace · 66 seconds" close={() => V(false)}>
          <Archive />
        </Dialog>
      )}
      {prompt && (
        <Dialog title="Use cloud OCR?" close={cancel}>
          <p>
            Local confidence or line arithmetic needs review. Send {prompt.n}{" "}
            rendered page(s) through Cloudflare to Mistral? Images may contain
            sensitive information. Bill-Diff does not save them on the server.
            Provider retention terms apply. Four free pages per browser.
          </p>
          <div ref={box} />
          <div className="actions">
            <button onClick={cancel}>Keep local</button>
            <button
              className="solid"
              onClick={async (e) => {
                e.currentTarget.disabled = true;
                try {
                  prompt.resolve(await challenge(box.current!));
                } catch (err) {
                  prompt.reject(err as Error);
                } finally {
                  Q(undefined);
                }
              }}
            >
              Allow rescue
            </button>
          </div>
        </Dialog>
      )}
      {bill && (
        <Dialog title="Manage billing" close={() => B(null)}>
          {bill.error ? (
            <>
              <p>{bill.error}</p>
              <button
                onClick={async () => {
                  try {
                    await post("account-link");
                    B({
                      error: "Check your billing inbox for a private link.",
                    });
                  } catch {
                    B({
                      error:
                        "Sign in using the welcome link or verify your Stripe receipt.",
                    });
                  }
                }}
              >
                Request account link
              </button>
            </>
          ) : (
            <>
              <h3>
                {money(bill.flagged)} flagged vs {money(bill.paid)} paid
              </h3>
              <p>
                Cumulative forwarded-invoice alerts and findings, including
                market changes. This is not verified savings.
              </p>
              <div className="actions">
                {bill.plan !== "pause" && (
                  <button onClick={() => billing("pause")}>
                    Pause monitoring · $15/mo
                  </button>
                )}
                <button className="solid" onClick={() => billing("manage")}>
                  Manage or cancel in Stripe →
                </button>
              </div>
            </>
          )}
        </Dialog>
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
