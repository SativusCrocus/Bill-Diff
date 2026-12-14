import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import type { Finding } from "../src/diff/shield";
export async function savings(
  rows: Finding[],
  practice: string,
  client: string,
) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.05, 0.2, 0.18);
  const money = (n: number) => "$" + (n / 100).toFixed(2);
  function print(
    s: string,
    x: number,
    y: number,
    size: number,
    strong = false,
    max = 510,
  ) {
    const face = strong ? bold : font;
    let t = s.normalize("NFKD").replace(/[^ -~]/g, "");
    while (face.widthOfTextAtSize(t, size) > max) t = t.slice(0, -1);
    page.drawText(t, { x, y, size, font: face, color: ink });
  }
  const hard = rows.filter((r) => !r.amber);
  print(practice, 40, 790, 16, true);
  print("Client Savings Audit", 40, 730, 30, true);
  print(client, 40, 694, 17);
  print(
    new Date().toISOString().slice(0, 10) +
      "   /   USD   /   After matched credits",
    40,
    665,
    11,
  );
  page.drawRectangle({
    x: 40,
    y: 535,
    width: 515,
    height: 96,
    color: rgb(0.89, 0.97, 0.86),
  });
  print("Potential billing adjustments", 56, 600, 12);
  print(money(hard.reduce((s, f) => s + f.cents, 0)), 56, 554, 28, true);
  print("Market alerts excluded: " + (rows.length - hard.length), 310, 570, 12);
  print("VENDOR", 40, 498, 10, true);
  print("INVOICE", 208, 498, 10, true);
  print("REVIEW", 333, 498, 10, true);
  print("USD", 474, 498, 10, true);
  hard.slice(0, 12).forEach((f, i) => {
    const y = 470 - i * 27;
    print(f.vendor, 40, y, 10, false, 154);
    print(f.invoice, 208, y, 10, false, 112);
    print(f.kind.replaceAll("_", " "), 333, y, 9, false, 132);
    print(money(f.cents), 474, y, 10, true, 80);
  });
  print(
    "Showing " +
      Math.min(12, hard.length) +
      " of " +
      hard.length +
      " billing findings. The total includes all billing findings.",
    40,
    124,
    10,
  );
  print(
    "Confirm delivery quantities, allowances and agreed rates before requesting credit.",
    40,
    82,
    10,
  );
  print("These estimates do not represent money recovered.", 40, 64, 10);
  return pdf.save();
}
