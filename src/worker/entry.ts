import { run, type Command } from "./audit";
self.onmessage = async ({ data }: MessageEvent<Command>) => {
  try {
    postMessage({ receipt: await run(data) });
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    postMessage({
      error:
        /^(Free scans|Use up to|The same invoice|Check invoice line counts|Cannot save|Browser storage)/.test(
          message,
        )
          ? message
          : "Unable to compare these files. Check the invoice dates, rows and USD amounts.",
    });
  }
};
