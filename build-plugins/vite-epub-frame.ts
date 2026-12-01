import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { Plugin } from "vite";

const fileName = "epub-frame.html";
const entry = fileURLToPath(new URL("../src/lib/epub-frame-runtime.ts", import.meta.url));

async function framePage(): Promise<string> {
  const result = await build({ entryPoints: [entry], bundle: true, write: false, format: "iife", target: "es2022", minify: true });
  const script = result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
  const digest = createHash("sha256").update(script).digest("base64");
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${digest}'; style-src 'unsafe-inline' blob:; img-src blob: data:; font-src blob: data:; media-src blob: data:; base-uri 'none'; form-action 'none'"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><script>${script}</script></body></html>`;
}

/** A fixed app-owned page. Its policy and script are independent of chapter HTML. */
export default function epubFrame(): Plugin {
  return {
    name: "nine-rings-epub-frame",
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        if (request.url?.split("?")[0] !== `/${fileName}`) return next();
        try {
          response.setHeader("Content-Type", "text/html; charset=utf-8");
          response.end(await framePage());
        } catch (error) { next(error); }
      });
    },
    async generateBundle() {
      this.emitFile({ type: "asset", fileName, source: await framePage() });
    },
  };
}
