import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { getRendererCsp } from "./src/shared/renderer-csp";

export default defineConfig(({ command }) => ({
  base: "./",
  plugins: [
    react(),
    {
      name: "ras-renderer-csp",
      transformIndexHtml(html) {
        return html.replace("__RAS_RENDERER_CSP__", getRendererCsp(command === "serve"));
      }
    }
  ],
  server: {
    host: "127.0.0.1",
    port: 5173
  },
  build: {
    outDir: "dist"
  }
}));
