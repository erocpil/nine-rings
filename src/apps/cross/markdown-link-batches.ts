import type { BrowserSettingsStore } from "../../lib/local-files/browser-workspace-contract";
import type { MarkdownPathMove } from "../../lib/local-files/markdown-link-repair";
import type { MarkdownMoveBatch } from "./MarkdownLinkUpdateDialog";

export const MARKDOWN_LINK_BATCHES_KEY = "markdown-link-batches-v1";
const MAX_MOVES = 100;
const MAX_ROOTS = 32;
const MAX_CHARS = 256 * 1024;

interface StoredBatch {
  moves: MarkdownPathMove[];
  updated: string[];
  updatedAt: number;
}

interface StoredBatches {
  version: 1;
  batches: Record<string, StoredBatch>;
}

function isPath(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 4096 && !value.includes("\0");
}

function parseMove(value: unknown): MarkdownPathMove | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { from, to } = value as { from?: unknown; to?: unknown };
  return isPath(from) && isPath(to) ? { from, to } : null;
}

function parseStored(raw: string | null): StoredBatches {
  if (!raw) return { version: 1, batches: {} };
  if (raw.length > MAX_CHARS) return { version: 1, batches: {} };
  try {
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== "object" || Array.isArray(data)) return { version: 1, batches: {} };
    const record = data as { version?: unknown; batches?: unknown };
    if (record.version !== 1 || !record.batches || typeof record.batches !== "object" || Array.isArray(record.batches)) {
      return { version: 1, batches: {} };
    }
    const batches: Record<string, StoredBatch> = {};
    for (const [rootId, entry] of Object.entries(record.batches)) {
      if (!isPath(rootId) || !entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const { moves, updated, updatedAt } = entry as { moves?: unknown; updated?: unknown; updatedAt?: unknown };
      if (!Array.isArray(moves) || moves.length > MAX_MOVES || !Array.isArray(updated) || updated.length > 10_000) continue;
      if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) continue;
      const parsedMoves = moves.map(parseMove);
      if (parsedMoves.some(move => !move)) continue;
      if (!updated.every(isPath)) continue;
      batches[rootId] = {
        moves: parsedMoves as MarkdownPathMove[],
        updated: [...new Set(updated)],
        updatedAt,
      };
    }
    return { version: 1, batches };
  } catch {
    return { version: 1, batches: {} };
  }
}

function writeStored(store: BrowserSettingsStore, value: StoredBatches) {
  const entries = Object.entries(value.batches)
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    .slice(0, MAX_ROOTS);
  const next: StoredBatches = { version: 1, batches: Object.fromEntries(entries) };
  const serialized = JSON.stringify(next);
  if (serialized.length > MAX_CHARS) throw new Error("待修引用记录超出容量");
  store.setItem(MARKDOWN_LINK_BATCHES_KEY, serialized);
}

export function readMarkdownLinkBatches(store: BrowserSettingsStore): Record<string, MarkdownMoveBatch> {
  const { batches } = parseStored(store.getItem(MARKDOWN_LINK_BATCHES_KEY));
  return Object.fromEntries(Object.entries(batches).map(([rootId, batch]) => [rootId, {
    rootId,
    moves: batch.moves,
    updated: new Set(batch.updated),
  }]));
}

export function latestMarkdownLinkBatch(store: BrowserSettingsStore): MarkdownMoveBatch | undefined {
  const { batches } = parseStored(store.getItem(MARKDOWN_LINK_BATCHES_KEY));
  const latest = Object.entries(batches).sort((a, b) => b[1].updatedAt - a[1].updatedAt)[0];
  if (!latest) return undefined;
  return { rootId: latest[0], moves: latest[1].moves, updated: new Set(latest[1].updated) };
}

export function readMarkdownLinkBatch(store: BrowserSettingsStore, rootId: string): MarkdownMoveBatch | undefined {
  const { batches } = parseStored(store.getItem(MARKDOWN_LINK_BATCHES_KEY));
  const batch = batches[rootId];
  if (!batch) return undefined;
  return { rootId, moves: batch.moves, updated: new Set(batch.updated) };
}

export function saveMarkdownLinkBatch(store: BrowserSettingsStore, batch: MarkdownMoveBatch) {
  const stored = parseStored(store.getItem(MARKDOWN_LINK_BATCHES_KEY));
  const newest = Object.values(stored.batches).reduce((max, entry) => Math.max(max, entry.updatedAt), 0);
  stored.batches[batch.rootId] = {
    moves: batch.moves.slice(-MAX_MOVES).map(move => ({ from: move.from, to: move.to })),
    updated: [...batch.updated],
    updatedAt: Math.max(Date.now(), newest + 1),
  };
  writeStored(store, stored);
}

export function clearMarkdownLinkBatch(store: BrowserSettingsStore, rootId: string) {
  const stored = parseStored(store.getItem(MARKDOWN_LINK_BATCHES_KEY));
  if (!(rootId in stored.batches)) return;
  delete stored.batches[rootId];
  writeStored(store, stored);
}

/** Same-root moves append while unfinished work remains; a later move after partial
 * apply clears `updated` so already-written files can be re-planned. */
export function appendMarkdownLinkMove(
  previous: MarkdownMoveBatch | undefined,
  rootId: string,
  move: MarkdownPathMove,
): MarkdownMoveBatch {
  const sameRoot = previous?.rootId === rootId;
  const moves = sameRoot ? [...previous.moves, move].slice(-MAX_MOVES) : [move];
  return { rootId, moves, updated: new Set() };
}
