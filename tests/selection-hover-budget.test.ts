import assert from "node:assert/strict";
import {
  SELECTION_HOVER_MAX_RATIO,
  SELECTION_HOVER_MAX_SPAN,
  selectionHoverBudgetFromSpan,
} from "../src/lib/selection-hover-budget";

assert.equal(selectionHoverBudgetFromSpan(80, 2000).allow, true);
assert.equal(selectionHoverBudgetFromSpan(80, 2000).reason, "ok");

assert.equal(selectionHoverBudgetFromSpan(SELECTION_HOVER_MAX_SPAN + 1, 20000).allow, false);
assert.equal(selectionHoverBudgetFromSpan(SELECTION_HOVER_MAX_SPAN + 1, 20000).reason, "span");

// Ratio rejects near-full selections on large docs that still fit under the span cap.
const docSize = 4000;
const oversizedRatio = Math.floor(docSize * SELECTION_HOVER_MAX_RATIO) + 1;
assert.ok(oversizedRatio <= SELECTION_HOVER_MAX_SPAN);
assert.equal(selectionHoverBudgetFromSpan(oversizedRatio, docSize).allow, false);
assert.equal(selectionHoverBudgetFromSpan(oversizedRatio, docSize).reason, "ratio");

// Short documents may select most of their text without tripping the ratio gate.
assert.equal(selectionHoverBudgetFromSpan(8, 18).allow, true);

// Typical short phrase selection stays available.
assert.equal(selectionHoverBudgetFromSpan(21, 22242).allow, true);

// Full-document select-all for the DPU validation note is rejected by span.
assert.equal(selectionHoverBudgetFromSpan(22242, 22242).allow, false);
assert.equal(selectionHoverBudgetFromSpan(22242, 22242).reason, "span");

console.log("selection-hover-budget tests passed");
