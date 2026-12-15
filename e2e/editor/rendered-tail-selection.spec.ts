import { expectRenderedTailSelection } from "../helpers/rendered-tail";
import { expect, test } from "@playwright/test";
import { createBlankDocument, setRenderedFixture, waitForSavedText } from "../helpers/document";
import { closeDocumentSidebar } from "../helpers/workspace";

for (const [mode, style] of [
  ["edit", "classic"], ["readonly", "paper"], ["virtual", "classic"], ["mobile", "paper"],
] as const) {
  test(`渲染末行下方只用于滚动，拖选止于正文 ${mode} ${style}`, async ({ page }) => {
    await page.addInitScript(({ mode, style }) => {
      localStorage.setItem("nr:experimentalReadonlyRendering", String(mode === "virtual"));
      localStorage.setItem("nine_rings_config", JSON.stringify({ interface_style: style }));
    }, { mode, style });
    await createBlankDocument(page);
    await closeDocumentSidebar(page);
    await setRenderedFixture(page, "<p>First line</p><p>Last selectable line</p>");
    await waitForSavedText(page, "Last selectable line");
    if (mode === "readonly" || mode === "virtual") {
      await page.getByRole("button", { name: "点击设为只读", exact: true }).click();
      await expect(page.locator(mode === "virtual" ? ".vr-body:visible" : ".note-editor-readonly .tiptap:visible")).toBeVisible();
    }
    if (mode === "mobile") await page.setViewportSize({ width: 390, height: 844 });
    const last = page.locator(".note-editor:visible .ProseMirror p").filter({ hasText: "Last selectable line" });
    await expectRenderedTailSelection(last);

    if (mode !== "virtual") {
      const topGap = await last.evaluate(p => {
        const scroll = p.closest(".note-editor-scroll")!;
        scroll.scrollTop = scroll.scrollHeight;
        const toolbar = scroll.querySelector(".note-editor-sticky");
        return p.getBoundingClientRect().top - (toolbar?.getBoundingClientRect().bottom ?? scroll.getBoundingClientRect().top);
      });
      expect(topGap).toBeLessThanOrEqual(2);
    }
  });
}
