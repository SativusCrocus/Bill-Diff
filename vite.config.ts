import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  root: resolve(__dirname, "web"),
  publicDir: resolve(__dirname, "fixtures"),
  build: {
    outDir: resolve(__dirname, "dist/web"),
    emptyOutDir: true,
    target: "es2022"
  },
  resolve: {
    alias: {
      "@core": resolve(__dirname, "src"),
      "@fixtures": resolve(__dirname, "fixtures")
    }
  },
  optimizeDeps: {
    include: ["pdfjs-dist"]
  }
});
