import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { EpubFrameCommand, EpubFrameEvent } from "../lib/epub-frame-protocol";

type Sentence = Extract<EpubFrameEvent, { type: "sentence" }>;
interface Session {
  voice: SpeechSynthesisVoice;
  rate: number;
  request: number;
  utterance?: SpeechSynthesisUtterance;
  timeout?: number;
}

export function useEpubSpeech(
  chapter: object | null,
  send: (message: EpubFrameCommand) => void,
  language?: string,
) {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [selected, select] = useState("");
  const [rate, setRate] = useState(1);
  const [state, setState] = useState<"idle" | "loading" | "reading" | "paused">("idle");
  const [notice, setNotice] = useState("");
  const [percent, setPercent] = useState(0);
  const id = useRef(0);
  const current = useRef<Session>();
  const synth = typeof SpeechSynthesisUtterance === "undefined" ? undefined : window.speechSynthesis;
  const preferred = (language?.trim() || navigator.language).replace("_", "-").toLowerCase();
  const voice = voices.find(item => item.voiceURI === selected) ??
    voices.find(item => item.lang.toLowerCase() === preferred) ??
    voices.find(item => item.lang.toLowerCase().split(/[-_]/)[0] === preferred.split("-")[0]) ??
    voices.find(item => item.default) ?? voices[0];

  useEffect(() => {
    if (!synth) return;
    const refresh = () => {
      try { setVoices(synth.getVoices().filter(item => item.localService)); }
      catch { setVoices([]); }
    };
    refresh();
    synth.addEventListener("voiceschanged", refresh);
    return () => synth.removeEventListener("voiceschanged", refresh);
  }, [synth]);

  const stop = useCallback((message = "") => {
    const session = current.current;
    current.current = undefined;
    if (session) {
      window.clearTimeout(session.timeout);
      if (session.utterance) {
        session.utterance.onend = session.utterance.onerror = null;
        synth?.cancel();
        if (synth?.paused) synth.resume();
      }
      send({ type: "stop-speech" });
    }
    setState("idle");
    setNotice(message);
  }, [send, synth]);
  useLayoutEffect(() => {
    const reset = () => stop();
    window.addEventListener("pagehide", reset);
    return () => {
      window.removeEventListener("pagehide", reset);
      reset();
    };
  }, [chapter, stop]);

  const request = (session: Session, first: boolean) => {
    const token = session.request = ++id.current;
    send({ type: "speech", request: token, first });
    session.timeout = window.setTimeout(() => {
      if (current.current === session && session.request === token)
        stop("未收到章节内容，请重试。");
    }, 5000);
  };
  const start = () => {
    if (!synth || !voice?.localService || !chapter || current.current) return;
    if (synth.speaking || synth.pending) {
      setNotice("语音正在使用中，请稍后再试。");
      return;
    }
    const session = current.current = { voice, rate, request: 0 };
    setNotice("");
    setPercent(0);
    setState("loading");
    request(session, true);
  };
  const receive = (event: Sentence) => {
    const session = current.current;
    if (!session || session.request !== event.request || !synth || session.utterance) return;
    window.clearTimeout(session.timeout);
    if (!event.sentence) {
      stop(state === "loading" ? "当前位置之后没有可朗读的文字。" : "本章朗读结束。");
      return;
    }
    const { text, percent } = event.sentence;
    try {
      if (!synth.getVoices().some(item => item.localService && item.voiceURI === session.voice.voiceURI)) {
        stop("本地语音已不可用。");
        return;
      }
      const utterance = new SpeechSynthesisUtterance(text);
      session.utterance = utterance;
      utterance.voice = session.voice;
      utterance.lang = session.voice.lang;
      utterance.rate = session.rate;
      utterance.onend = () => {
        if (current.current !== session || session.utterance !== utterance) return;
        session.utterance = undefined;
        request(session, false);
      };
      utterance.onerror = () => {
        if (current.current === session && session.utterance === utterance) stop("无法朗读，请检查本地语音。");
      };
      setPercent(percent);
      setState("reading");
      synth.speak(utterance);
    } catch {
      stop("无法朗读，请检查本地语音。");
    }
  };
  const toggle = () => {
    if (!current.current?.utterance || !synth) return;
    if (state === "paused") { synth.resume(); setState("reading"); }
    else if (state === "reading") { synth.pause(); setState("paused"); }
  };
  return { start, stop, receive, toggle, state, notice, voices, voice, select, rate, setRate, percent };
}
