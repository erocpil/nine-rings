import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { CloseBatchRow } from "./close-batch";

interface Destination { key: string; path: string }
interface Request { id: string; name: string }
const release = (key: string) => { void invoke("workbench_buffer_release_destination", { key }).catch(() => {}); };

export function proposedNameErrors(requests: Request[]) {
  const key = (name: string) => name.normalize("NFC").toLowerCase().normalize("NFC");
  const seen = new Set<string>(), duplicates = new Set<string>();
  for (const { name } of requests) {
    if (seen.has(key(name))) duplicates.add(key(name));
    seen.add(key(name));
  }
  return requests.map(({ name }) => {
    if (!name.trim() || name !== name.trim() || name === "." || name === ".." || /[\\/:]/.test(name) ||
      [...name].some(c => c.charCodeAt(0) < 32) || new TextEncoder().encode(name).length > 255) return "请填写有效的文件名，不能包含路径。";
    if (duplicates.has(key(name))) return "清单中的文件名重复。";
    return null;
  });
}

export function useBatchDestination(untitled: CloseBatchRow[], included: Set<string>) {
  const [destination, setDestination] = useState<Destination>();
  const [names, setNames] = useState<Record<string, string>>({});
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState("");
  const [checked, setChecked] = useState<{ request: string; errors: (string | null)[] }>();
  const live = useRef(false);
  const current = useRef<Destination>();
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; if (current.current) release(current.current.key); };
  }, []);
  const choose = async () => {
    if (choosing) return false;
    setChoosing(true); setError("");
    try {
      const next = await invoke<Destination | null>("workbench_buffer_choose_destination", { ids: untitled.map(row => row.bufferId) });
      if (!next) return false;
      if (!live.current) { release(next.key); return false; }
      setNames(previous => Object.fromEntries(untitled.map((row,index) => [row.id, previous[row.id] ?? `未命名 ${index+1}.txt`])));
      current.current = next;
      setDestination(next);
      return true;
    } catch (cause) { setError(String(cause)); return false; }
    finally { if (live.current) setChoosing(false); }
  };
  const selected = untitled.filter(row => included.has(row.id));
  const items = selected.map(row => ({ id: row.bufferId!, name: names[row.id] ?? "" }));
  const local = proposedNameErrors(items);
  const request = destination && items.length && !local.some(Boolean) ? JSON.stringify({ key: destination.key, items }) : "";
  useEffect(() => {
    if (!request) { setChecked(undefined); return; }
    let active = true;
    const timer = window.setTimeout(() => {
      void invoke<(string | null)[]>("workbench_buffer_check_destinations", JSON.parse(request)).then(errors => {
        if (active) setChecked({ request, errors });
      }, cause => {
        if (active) setChecked({ request, errors: JSON.parse(request).items.map(() => String(cause)) });
      });
    }, 180);
    return () => { active = false; clearTimeout(timer); };
  }, [request]);
  const checking = Boolean(request && checked?.request !== request);
  const errors = request && checked?.request === request ? checked.errors : local;
  return {
    destination, choose, choosing, names, error, checking,
    invalid: checking || errors.length !== items.length || errors.some(Boolean) || (!!items.length && !destination),
    issues: new Map(selected.map((row,index) => [row.id, errors[index]])),
    edit: (id: string, name: string) => setNames(previous => ({ ...previous, [id]: name })),
    target: (id: string) => destination && included.has(id) && names[id] ? { key: destination.key, name: names[id] } : undefined,
  };
}
