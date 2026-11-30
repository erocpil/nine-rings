import React, { Suspense } from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { getAdapter } from "./lib/storage";
import "./styles.css";
import { recordReaderDiagnostic } from "./lib/reader-diagnostics";
import { PasswordDialogHost } from "./components/PasswordDialog";
import { GitHubPushStatus } from "./components/GitHubPushStatus";
import { PanelPreferencesContext } from "./components/PanelPreferencesContext";
import { browserPanelPreferences } from "./lib/browser-panel-preferences";

const QuickTooltips = React.lazy(() =>
  import("./components/QuickTooltips").then((module) => ({
    default: module.QuickTooltips,
  })),
);

recordReaderDiagnostic("boot");
window.addEventListener("pagehide", () => recordReaderDiagnostic("pagehide"));

// 不等待 React effects 才请求 Web IndexedDB / Tauri 存储实现。动态导入在
// 应用外壳渲染时并行进行，可缩短随后读取上次文档的关键路径。
void getAdapter().catch((error) => {
  console.warn("[Storage] 启动预热失败，将在读取数据时重试:", error);
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <PasswordDialogHost />
      <GitHubPushStatus />
      <Suspense fallback={null}><QuickTooltips /></Suspense>
      <Suspense fallback={<div style={{ padding: "1rem", fontSize: 13, color: "var(--text-muted)" }}>加载中...</div>}>
        <PanelPreferencesContext.Provider value={browserPanelPreferences}><App /></PanelPreferencesContext.Provider>
      </Suspense>
    </ErrorBoundary>
  </React.StrictMode>
);
