import type { useEpubSpeech } from "../hooks/useEpubSpeech";
type Speech = ReturnType<typeof useEpubSpeech>;

export function EpubSpeechSettings({ speech, ready, close }: { speech: Speech; ready: boolean; close(): void }) {
  const active = speech.state !== "idle";
  return (
    <div className="reader-speech-settings">
      <strong>朗读本章</strong>
      {!speech.voice ? <span>没有可用的本地语音，请检查系统语音设置。</span> : <>
        <label>本地语音
          <select aria-label="朗读声音" disabled={active} value={speech.voice.voiceURI}
            onChange={event => speech.select(event.target.value)}>
            {speech.voices.map((voice, index) =>
              <option key={index} value={voice.voiceURI}>{voice.name} · {voice.lang}</option>)}
          </select>
        </label>
        <label>语速
          <select aria-label="朗读语速" disabled={active} value={speech.rate} onChange={event => speech.setRate(Number(event.target.value))}>
            {[0.75, 1, 1.25, 1.5, 2].map(speed => <option key={speed} value={speed}>{speed}×</option>)}
          </select>
        </label>
        <button type="button" disabled={!ready || active} onClick={() => { speech.start(); close(); }}>
          从当前位置朗读
        </button>
      </>}
    </div>
  );
}

export function EpubSpeechControls({ speech }: { speech: Speech }) {
  if (speech.state === "idle" && !speech.notice) return null;
  return (
    <div className="reader-speech-bar" role="group" aria-label="EPUB 朗读">
      {speech.notice ? <>
        <span role="status">{speech.notice}</span>
        <button type="button" onClick={() => speech.stop()}>关闭提示</button>
      </> : <>
        <span>本章 {speech.percent}%</span>
        <button type="button" onClick={speech.toggle} disabled={speech.state === "loading"}>
          {speech.state === "paused" ? "继续朗读" : "暂停朗读"}
        </button>
        <button type="button" onClick={() => speech.stop()}>停止朗读</button>
      </>}
    </div>
  );
}
