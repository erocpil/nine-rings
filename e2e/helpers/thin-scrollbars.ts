import { expect, type Locator } from "@playwright/test";

/** Native Gecko tracks follow the platform metric. In headless mode it can
 * resolve even an explicit thin scrollbar to none. Also prove content moves. */
export async function expectThinScrollbars(scroller: Locator, width: number, height: number) {
  const bars = await scroller.evaluate(element => {
    const left = element.scrollLeft;
    element.scrollLeft = element.scrollWidth;
    const offset = element.scrollLeft;
    element.scrollLeft = left;
    if (CSS.supports("selector(::-webkit-scrollbar)")) {
      const style = getComputedStyle(element, "::-webkit-scrollbar");
      return { offset, size: { width: style.width, height: style.height } };
    }
    const probe = document.createElement("div");
    probe.style.cssText = "position:absolute;visibility:hidden;scrollbar-width:thin";
    document.body.append(probe);
    const thin = getComputedStyle(probe).scrollbarWidth;
    probe.remove();
    return { offset, thin, actual: getComputedStyle(element).scrollbarWidth };
  });
  expect(bars.offset).toBeGreaterThan(80);
  if (bars.size) expect(bars.size).toEqual({ width: `${width}px`, height: `${height}px` });
  else expect(bars.actual).toBe(bars.thin);
}
