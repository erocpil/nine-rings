import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Separate entry graph keeps unrelated browser/editor assets out of the signed helper.
export default defineConfig({
  publicDir: false,
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify("cross") },
  build: {
    outDir: ".local-tools/capture-dist",
    rollupOptions: { input: fileURLToPath(new URL("./capture.html", import.meta.url)) },
  },
});
