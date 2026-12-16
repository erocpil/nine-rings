import { useState } from "react";
import type { BrowserSettingsStore } from "../lib/local-files/browser-workspace-contract";
import {
  addEpubPreset, readEpubPresets, removeEpubPreset,
  type EpubPreset, type EpubTypography,
} from "../lib/local-files/epub-presets";

export function EpubPresetControls({ settings, current, apply }: {
  settings: BrowserSettingsStore;
  current: EpubTypography;
  apply(preset: EpubPreset): void;
}) {
  const [presets, setPresets] = useState(() => {
    try { return readEpubPresets(settings); } catch { return null; }
  });
  const [name, setName] = useState("");
  const [selected, select] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const preset = presets?.find(item => item.name === selected);
  const report = (cause: unknown) => setError(cause instanceof Error && !(cause instanceof DOMException)
    ? cause.message : "无法保存排版预设，请检查本机存储空间。");
  return (
    <div className="reader-epub-presets">
      <strong>排版预设</strong>
      {presets === null ? <span role="alert">无法读取本机预设，原记录已保留。</span> : <>
        {presets.length > 0 && (
          <div>
            <select aria-label="选择 EPUB 排版预设" value={selected}
              onChange={event => { select(event.target.value); setConfirm(false); setError(""); }}>
              <option value="">选择预设</option>
              {presets.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
            </select>
            {confirm && preset ? <>
              <button type="button" onClick={() => {
                try {
                  setPresets(removeEpubPreset(settings, preset));
                  select("");
                  setConfirm(false);
                  setError("");
                } catch (cause) { report(cause); }
              }}>确认删除</button>
              <button type="button" onClick={() => setConfirm(false)}>取消</button>
            </> : <>
              <button type="button" disabled={!preset} onClick={() => { if (preset) apply(preset); }}>应用预设</button>
              <button type="button" disabled={!preset} onClick={() => setConfirm(true)}>删除预设</button>
            </>}
          </div>
        )}
        <form onSubmit={event => {
          event.preventDefault();
          try {
            const next = addEpubPreset(settings, { ...current, name });
            setPresets(next);
            select(next[next.length - 1].name);
            setName("");
            setConfirm(false);
            setError("");
          } catch (cause) { report(cause); }
        }}>
          <input value={name} aria-label="EPUB 排版预设名称" placeholder="新预设名称" maxLength={40}
            onChange={event => { setName(event.target.value); setError(""); }} />
          <button type="submit" disabled={!name.trim()}>保存当前排版</button>
        </form>
        {error && <span role="alert">{error}</span>}
      </>}
    </div>
  );
}
