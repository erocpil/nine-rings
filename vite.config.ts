import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import importPlugin from "./build-plugins/vite-import-plugin";
import pwaPlugin from "./build-plugins/vite-pwa-plugin";
import pdfjsCMapAssets from "./build-plugins/vite-pdfjs-cmaps-plugin";
import pcre2Assets from "./build-plugins/vite-pcre2-assets";
import epubFrame from "./build-plugins/vite-epub-frame";
import { execSync } from "child_process";
import { readFileSync } from "fs";
import { fileURLToPath } from "node:url";

const host = process.env.TAURI_DEV_HOST;
const port = parseInt(process.env.VITE_DEV_PORT || "1420", 10);

function buildVersion(): string {
  try {
    const hash = execSync("git rev-parse --short=7 HEAD", { encoding: "utf-8" }).trim();
    const ts = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15); // 20260711T1530
    return `${hash}.${ts}`;
  } catch {
    // 非 git 环境回退到 package.json version
    const pkg = JSON.parse(readFileSync("./package.json", "utf-8"));
    return `v${pkg.version}`;
  }
}

export default defineConfig(async () => {
  const version = buildVersion();
  const normalizePath = (id: string): string => id.split("\\").join("/");
  const packagePath = (id: string, name: string): boolean =>
    id.includes(`/node_modules/${name}/`);
  const mermaidRuntimePackages = [
    "@braintree/sanitize-url", "@iconify/utils", "@mermaid-js/parser",
    "cytoscape", "cytoscape-cose-bilkent", "cytoscape-fcose",
    "d3", "d3-sankey", "dagre-d3-es", "dayjs", "dompurify",
    "khroma", "lodash-es", "marked", "roughjs", "stylis", "ts-dedent", "uuid",
    "@chevrotain/regexp-to-ast", "chevrotain", "chevrotain-allstar",
    "cose-base", "layout-base", "langium", "vscode-languageserver",
    "vscode-languageserver-protocol", "vscode-languageserver-types",
  ];
  const isLazyModule = (id: string, suffix: string): boolean =>
    normalizePath(id).endsWith(`/src/${suffix}`);

  return ({
  plugins: [react(), importPlugin(), pdfjsCMapAssets(), pcre2Assets(), epubFrame(), pwaPlugin(version)],
  // The clang-format WASM package is reached through a lazy module Worker,
  // which Vite's dependency scan cannot see before the first format action.
  // Prebundle it at server startup so it cannot trigger a mid-suite HMR reload.
  optimizeDeps: { include: ["pdfjs-dist/web/pdf_viewer.mjs", "@wasm-fmt/clang-format/vite"] },
  // The dependency's browser export uses document.createElement and crashes module Workers.
  resolve: { alias: { "decode-named-character-reference": fileURLToPath(new URL("./node_modules/decode-named-character-reference/index.js", import.meta.url)) } },
  worker: { format: "es", plugins: () => [pcre2Assets()] },
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  build: {
    // NoteEditor is loaded on demand and is 607 kB minified but about 196 kB
    // gzip. Keep Vite's raw-size warning above that known chunk; gzip budgets
    // are enforced separately by `npm run bundle-size`.
    chunkSizeWarningLimit: 650,
    rollupOptions: {
      input: { index: fileURLToPath(new URL("./index.html", import.meta.url)), pdfPrint: fileURLToPath(new URL("./pdf-print.html", import.meta.url)) },
      output: {
        // 懒加载组件只把组件自身放入命名 chunk。Rollup 的旧默认行为会把其
        // 依赖一并吸入手动 chunk；主应用复用这些依赖时，浏览器反而必须在
        // 首屏预加载设置、回收站、编辑器等所有延迟功能。
        onlyExplicitManualChunks: true,
        manualChunks(id) {
          if (!id) return undefined;
          const normalized = normalizePath(id);
          // Shared native command registration has no dependency on App/editor
          // code. Keep it separate so macOS menus do not enlarge the entry chunk.
          if (["/src/lib/runtime.ts", "/src/lib/native-menu-registry.ts", "/src/hooks/useNativeMenuActions.ts", "/src/hooks/useNativeMenuHost.ts", "/src/hooks/useEditorCommandShortcuts.ts", "/src/lib/editor-shortcuts.ts", "/src/lib/native-menu-catalog.json"].some(path => normalized.endsWith(path))) return "platform-runtime";
          // The CJK attention construct depends only on the Markdown kernel.
          if (normalized.endsWith("/src/lib/cjk-emphasis.ts")) return "markdown";
          if (normalized.endsWith("/src/lib/editor-color.ts")) return "markdown";

          if (normalized.includes("/node_modules/")) {
            // Admission tooling is used only when a third-party package is inspected.
            // Keep its compiler/SemVer dependencies out of the startup vendor graph.
            if (["ajv", "fast-uri", "json-schema-traverse", "fast-deep-equal", "require-from-string", "semver"].some(name => packagePath(normalized, name))) return "plugin-package-validation";
            // PCRE2 is downloaded only when regular-expression search is used.
            if (packagePath(normalized, "pcre2-wasm")) return undefined;
            // Keep Mermaid's source and diagram-specific dependencies in the
            // dynamic-import graph. Assigning every Mermaid module to one
            // manual chunk eagerly pulls all diagram engines into the shared
            // vendor chunk and collapses Mermaid's per-diagram lazy loading.
            if (packagePath(normalized, "mermaid")
              || mermaidRuntimePackages.some((name) => packagePath(normalized, name))) {
              return undefined;
            }
            // CodeMirror is only needed for source mode and interactive code
            // blocks. Leave its parser, language data and Vim extension in the
            // lazy NoteEditor graph instead of the startup vendor chunk.
            if (normalized.includes("/node_modules/@codemirror/")
              || normalized.includes("/node_modules/@lezer/")
              || normalized.includes("/node_modules/@replit/")) {
              return undefined;
            }
            // KaTeX only loads after a formula is mounted; ship its JS/fonts as
            // a local lazy chunk so math also works offline and on mobile.
            if (normalized.includes("/node_modules/katex/dist/fonts/") && normalized.includes("?inline")) {
              return /KaTeX_(Main|Math)-/.test(normalized) ? "document-export-main-fonts" : "document-export-symbol-fonts";
            }
            if (normalized.includes("/node_modules/katex/")) return "katex";
            // PDF 阅读器是独立的按需界面；PDF.js 体积较大，不能并入普通
            // 文档首屏共用的 vendor chunk。
            if (normalized.includes("/node_modules/pdfjs-dist/")) return "pdfjs";
            // PDF 写入库只在用户导出标准批注时加载，不能增加移动端打开
            // 阅读器或应用首屏的内存与解析开销。
            if (normalized.includes("/node_modules/pdf-lib/")
              || normalized.includes("/node_modules/@pdf-lib/")
              || normalized.includes("/node_modules/pako/")) {
              return "pdf-edit";
            }
            if (normalized.includes("/node_modules/@tiptap/") || normalized.includes("/node_modules/prosemirror-")) {
              return "editor";
            }
            if (normalized.includes("/node_modules/@dnd-kit/")) {
              return "dnd";
            }
            if (normalized.includes("/node_modules/@tauri-apps")) {
              return "tauri-shim";
            }
            if (/\/node_modules\/(?:mdast-|micromark|hast-|parse5\/|entities\/|decode-named-character-reference\/|character-|property-information\/|space-separated-tokens\/|comma-separated-tokens\/|ccount\/|longest-streak\/|devlop\/|unist-|trim-lines\/|vfile|zwitch\/|hastscript\/|web-namespaces\/|markdown-table\/|dequal\/|escape-string-regexp\/)/.test(normalized)) return "markdown";
            return "vendor";
          }

          if (isLazyModule(normalized, "components/SettingsPanel.tsx")) return "settings";
          if (isLazyModule(normalized, "components/VersionHistory.tsx")) return "note-history";
          if (isLazyModule(normalized, "components/DebugPanel.tsx")) return "debug";
          if (isLazyModule(normalized, "components/RecycleBin.tsx")) return "recycle";
          if (isLazyModule(normalized, "components/DocCreateDialog.tsx")) return "doc-create";
          if (isLazyModule(normalized, "components/PropertiesPanel.tsx")) return "properties";
          if (normalized.includes("/lib/sync/github.ts")) return "github-sync";

          return undefined;
        },
      },
    },
  },
  clearScreen: false,
  server: {
    port,
    strictPort: true,
    host: host || false,
    hmr: host
      ? { protocol: "ws", host, port: port + 1 }
      : undefined,
    watch: {
      // Trace snapshots contain HTML. Watching them broadcasts full-reload
      // during E2E, destroying otherwise valid editor/browser contexts.
      ignored: ["**/src-tauri/**", "**/.local-tools/**", "**/test-results/**", "**/playwright-report/**"],
    },
  },
  });
});
