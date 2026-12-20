// Each band contains one signature per physical pixel row. Hashes are hints
// for the user to review, never permission to drop pixels without confirmation.
export type Alignment = {
  kind: "matched" | "manual" | "same" | "reverse";
  overlap: number;
  trim: number;
};

// Match the suffix of the previous image against the new prefix in linear time.
export function overlap(before: Uint32Array, next: Uint32Array): number {
  if (!next.length || !before.length) return 0;
  const border = new Uint32Array(next.length);
  const advance = (i: number, row: number) => {
    while (i > 0 && (i === next.length || next[i] !== row)) i = border[i - 1];
    return i + (next[i] === row ? 1 : 0);
  };
  for (let i = 1; i < next.length; i++)
    border[i] = advance(border[i - 1], next[i]);
  let length = 0;
  for (const row of before) length = advance(length, row);
  if (
    length < 8 ||
    length === next.length ||
    new Set(next.subarray(0, length)).size < 3
  )
    return 0;
  return length;
}

// Flat backgrounds and repeating rules have many equally good offsets. Only
// let unique triples of adjacent rows vote. Check actual rows again below.
function anchors(rows: Uint32Array) {
  const at = new Map<number, number>();
  for (let i = 1; i + 1 < rows.length; i++) {
    if (rows[i - 1] === rows[i] && rows[i] === rows[i + 1]) continue;
    const key =
      Math.imul(Math.imul(rows[i - 1], 16777619) ^ rows[i], 16777619) ^
      rows[i + 1];
    at.set(key, at.has(key) ? -1 : i);
  }
  return at;
}

const manual: Alignment = { kind: "manual", overlap: 0, trim: 0 };

export function align(before: Uint32Array[], next: Uint32Array[]): Alignment {
  const h = before[0]?.length;
  if (
    !h ||
    before.length !== next.length ||
    before.some((b, i) => b.length !== h || next[i].length !== h)
  )
    return manual;
  let changed = 0;
  for (let i = 0; i < before.length; i++)
    for (let y = 0; y < h; y++) if (before[i][y] !== next[i][y]) changed++;
  if (!changed) return { ...manual, kind: "same" };

  // Fast path for an unobstructed screen. Repeating patterns still need
  // independent evidence of the distance and direction of the scroll.
  const exact = overlap(before[0], next[0]);
  if (
    exact &&
    new Set(next[0].subarray(0, exact)).size > exact * 0.8 &&
    before.every((b, i) => overlap(b, next[i]) === exact)
  ) {
    return { kind: "matched", overlap: exact, trim: 0 };
  }

  const votes = new Uint32Array(h * 2);
  for (let i = 0; i < before.length; i++) {
    const old = anchors(before[i]);
    for (const [key, y] of anchors(next[i])) {
      const last = old.get(key);
      if (y > 0 && last !== undefined && last > 0 && last !== y)
        votes[h + last - y]++;
    }
  }
  let best = 0,
    runnerUp = 0;
  for (let i = 1; i < votes.length; i++) {
    if (votes[i] > votes[best]) {
      runnerUp = votes[best];
      best = i;
    } else runnerUp = Math.max(runnerUp, votes[i]);
  }
  if (votes[best] < 6 || runnerUp * 2 >= votes[best]) {
    // A blinking caret or a small cursor change is not a new screenful.
    return changed < h * before.length * 0.015
      ? { ...manual, kind: "same" }
      : manual;
  }
  const dy = best - h;
  if (dy < 0) return { ...manual, kind: "reverse" };

  // A sticky header or footer breaks the exact suffix match. Find the
  // longest corroborated run in the moving content. Allow one animated band
  // (cursor, spinner), but don't count stationary sidebars as evidence.
  const total = h - dy;
  const stationary = before.map((b, i) =>
    b.every((row, y) => row === next[i][y]),
  );
  let run = 0,
    evidence = 0,
    longest = 0,
    seam = 0;
  for (let y = 0; y < total; y++) {
    let different = 0,
      moving = 0;
    for (let i = 0; i < before.length; i++) {
      if (stationary[i]) continue;
      if (before[i][dy + y] !== next[i][y]) different++;
      else if (
        before[i][y] !== next[i][y] ||
        before[i][dy + y] !== next[i][dy + y]
      )
        moving++;
    }
    if (different > Math.floor(before.length / 4)) {
      run = evidence = 0;
      continue;
    }
    run++;
    if (moving) evidence++;
    if (run >= 8 && evidence >= 4 && run > longest) {
      longest = run;
      seam = y + 1;
    }
  }
  if (!seam) return manual;
  return { kind: "matched", overlap: total, trim: total - seam };
}
