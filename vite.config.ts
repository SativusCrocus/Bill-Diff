import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  worker: {format:"es"},
  root: resolve(import.meta.dirname, "web"),
  publicDir: resolve(import.meta.dirname, "web/public"),
  build: {
    outDir: resolve(import.meta.dirname, "dist/web"),
    emptyOutDir: true,
    target: "es2022"
  },
  resolve: {
    alias: {
      "@core": resolve(import.meta.dirname, "src"),
      "@fixtures": resolve(import.meta.dirname, "fixtures")
    }
  },
  optimizeDeps: {
    include: ["pdfjs-dist"]
  }
});
