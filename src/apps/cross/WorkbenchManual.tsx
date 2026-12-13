import { createRoot } from "react-dom/client";
import manual from "../../../docs/features/cross-user-manual.md?raw";
import { MarkdownSplitPreview } from "../../components/MarkdownSplitPreview";
import { browserSettings } from "../../lib/local-files/browser-settings";
import { SourceNavigationDocument } from "../../lib/markdown-source-navigation";
import { useWorkbenchAppearance } from "./Palette";
import { CROSS_SETTINGS_PREFIX, migrateCrossSettings } from "./storage";
import "../../styles.css";
import "./workbench.css";

const document = SourceNavigationDocument.from(manual, { ops: [] });
try { migrateCrossSettings(); }
catch (cause) { console.error("Could not migrate Cross settings", cause); }
const settings = browserSettings(CROSS_SETTINGS_PREFIX);

function WorkbenchManual() {
  useWorkbenchAppearance(settings);
  return <main className="cross-app workbench-manual" aria-label="Cross 用户手册">
    <MarkdownSplitPreview revision={document} sourceEditor={null} enabled live={false} sync={false}
      fontSize={16} highlightActiveLine={false}>{null}</MarkdownSplitPreview>
  </main>;
}

createRoot(window.document.getElementById("root")!).render(<WorkbenchManual />);
