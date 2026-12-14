import { mkdirSync, copyFileSync } from "node:fs";
mkdirSync("web/public/ocr", { recursive: true });
for (const path of [
  "tesseract.js/dist/worker.min.js",
  "tesseract.js-core/tesseract-core-lstm.wasm.js",
  "@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz",
]) {
  copyFileSync(
    "node_modules/" + path,
    "web/public/ocr/" + path.split("/").pop(),
  );
}
