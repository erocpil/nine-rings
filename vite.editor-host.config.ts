import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import importPlugin from "./build-plugins/vite-import-plugin";
import pcre2Assets from "./build-plugins/vite-pcre2-assets";

export default defineConfig({
  base: "./",
  plugins: [react(), importPlugin(), pcre2Assets()],
  worker: { format: "es", plugins: () => [pcre2Assets()] },
  resolve: {
    alias: {
      "decode-named-character-reference": fileURLToPath(new URL("./node_modules/decode-named-character-reference/index.js", import.meta.url)),
    },
  },
  define: { __APP_VERSION__: JSON.stringify("editor-host-fixture") },
  build: {
    outDir: ".local-tools/editor-host-dist",
    rollupOptions: {
      input: fileURLToPath(new URL("./e2e/fixtures/editor-host/index.html", import.meta.url)),
    },
  },
});
