import { expect, it, vi } from "vitest";
import {
  centerSearchMatch,
  searchScrollOffset,
} from "../../src/lib/search-scroll";

const view = { top: 0, bottom: 800 };
const scroll = { top: 1000, max: 5000 };
const rect = (top: number, bottom: number, left = 0, right = 400) => ({
  top,
  bottom,
  left,
  right,
});

it("centers the match when no panel covers it", () => {
  expect(searchScrollOffset(rect(900, 920), view, scroll)).toEqual({
    top: 1510,
    clear: true,
  });
  expect(
    searchScrollOffset(rect(900, 920), view, scroll, rect(0, 100)),
  ).toEqual({ top: 1510, clear: true });
  expect(
    searchScrollOffset(rect(900, 920), view, scroll, rect(300, 500, 500, 900)),
  ).toEqual({ top: 1510, clear: true });
});

it("centers in the larger free band around a covering panel", () => {
  expect(
    searchScrollOffset(rect(900, 920), view, scroll, rect(300, 420)),
  ).toEqual({ top: 1296, clear: true });
  expect(
    searchScrollOffset(rect(900, 920), view, scroll, rect(380, 500)),
  ).toEqual({ top: 1724, clear: true });
});

it("falls back to the other band at a scroll limit", () => {
  // The larger band below is unreachable at the top of the document.
  expect(
    searchScrollOffset(
      rect(200, 220),
      view,
      { top: 0, max: 5000 },
      rect(150, 300),
    ),
  ).toEqual({ top: 139, clear: true });
});

it("reports a match that scrolling cannot uncover", () => {
  expect(
    searchScrollOffset(rect(20, 40), view, { top: 0, max: 5000 }, rect(0, 100)),
  ).toEqual({ top: 0, clear: false });
  expect(
    searchScrollOffset(rect(900, 920), view, scroll, rect(0, 800)),
  ).toEqual({ top: 1510, clear: false });
});

function root(scrollTop = 0) {
  return {
    scrollTop,
    scrollHeight: 5800,
    clientHeight: 800,
    getBoundingClientRect: () => rect(0, 800, 0, 1000),
    ownerDocument: { defaultView: { innerHeight: 800 } },
  } as unknown as HTMLElement;
}

it("moves an unplaced panel only when scrolling is insufficient", () => {
  const dodge = vi.fn();
  centerSearchMatch(root(1000), rect(900, 920), undefined, {
    rect: rect(300, 420),
    dodge,
  });
  expect(dodge).not.toHaveBeenCalled();
  const element = root();
  centerSearchMatch(element, { top: 20, bottom: 40 }, undefined, {
    rect: rect(0, 100),
    dodge,
  });
  expect(element.scrollTop).toBe(0);
  expect(dodge).toHaveBeenCalledWith(692);
  centerSearchMatch(root(), rect(700, 720), undefined, {
    rect: rect(650, 750),
    dodge,
  });
  expect(dodge).toHaveBeenCalledTimes(1);
  centerSearchMatch(root(), rect(760, 780), 600, {
    rect: rect(600, 800),
    dodge,
  });
  expect(dodge).toHaveBeenCalledTimes(1);
  const short = { ...root(), scrollHeight: 800 } as HTMLElement;
  centerSearchMatch(short, rect(700, 720), undefined, {
    rect: rect(650, 750),
    dodge,
  });
  expect(dodge).toHaveBeenLastCalledWith(8);
  const placed = root();
  centerSearchMatch(placed, rect(20, 40), undefined, { rect: rect(0, 100) });
  expect(placed.scrollTop).toBe(0);
});

it("leaves scrolling alone without a visible area", () => {
  const element = root(50);
  centerSearchMatch(element, rect(20, 40), 800);
  expect(element.scrollTop).toBe(50);
});
