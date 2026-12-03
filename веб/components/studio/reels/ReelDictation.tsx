"use client";

import { useEffect, useRef, useState } from "react";
import { Mic, Square } from "lucide-react";
import { errorText, productionRequest } from "../production/client";
import { getSpeechRecognitionCtor, type SpeechRecognitionLike } from "../workspace/speech-recognition";

type Result = {id: string; status: string; text?: string; error?: string; errorCode?: string};
type Recording = {id: string; blob: Blob};
type Props = {
  cardId: string; csrf: string; disabled: boolean; onBusy: (busy: boolean) => void;
  onPartial: (text: string) => void; onTranscript: (text: string) => void;
};
const maxSize = 3 * 1024 * 1024;
const formats = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus", "audio/webm"];

export function ReelDictation({cardId, csrf, onTranscript, onPartial, disabled, onBusy}: Props) {
  const [state, setState] = useState<"idle"|"starting"|"recording"|"processing">("idle");
  const [notice, setNotice] = useState("");
  const [retryable, setRetryable] = useState(false);
  const session = useRef<AbortController | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const queue = useRef<Recording[]>([]);
  useEffect(() => () => { session.current?.abort(); }, []);

  async function readPhrase(recording: Recording, signal: AbortSignal) {
    const endpoint = "/cards/" + encodeURIComponent(cardId) + "/dictation/" + recording.id;
    let result = await productionRequest<Result>(endpoint, {
      method: "POST", headers: {"Content-Type": recording.blob.type.split(";")[0]}, body: recording.blob, signal,
    }, csrf);
    let pollDelay = 750;
    while (["running", "queued", "retrying"].includes(result.status)) {
      await new Promise(resolve => setTimeout(resolve, pollDelay));
      pollDelay = Math.min(pollDelay * 1.25, 3000);
      signal.throwIfAborted();
      result = await productionRequest<Result>(endpoint, {signal});
    }
    if (result.errorCode === "no_dictation_speech") return "";
    if (!result.text?.trim()) {
      // A terminal job cannot be rerun under its old ID. Network retries retain their ID.
      recording.id = crypto.randomUUID();
      throw new Error(result.error || "Речь не распознана.");
    }
    return result.text.trim();
  }

  async function start(retryOnly = false) {
    if (session.current) return;
    const controller = new AbortController();
    const {signal} = controller;
    session.current = controller;
    onBusy(true); setRetryable(false); setState(retryOnly ? "processing" : "starting");
    setNotice(retryOnly ? "Распознаём оставшуюся запись…" : "");
    let stopped = retryOnly;
    let draining = false;
    let accepted = false;
    let failed = "";
    let provisional = "";
    let capturing = false;
    function finish() {
      if (!stopped || capturing || draining || signal.aborted || session.current !== controller) return;
      if (provisional && !queue.current.length) { onTranscript(provisional); accepted = true; }
      else onPartial("");
      session.current = null; stop.current = null;
      setState("idle"); onBusy(false); setRetryable(Boolean(queue.current.length));
      setNotice(failed || (accepted ? "Расшифровка добавлена в сообщение" : "Речь не обнаружена. Проверьте выбранный микрофон."));
    }
    async function drain() {
      if (draining || signal.aborted || failed) return;
      draining = true;
      try {
        while (queue.current.length) {
          const phrase = await readPhrase(queue.current[0], signal);
          signal.throwIfAborted();
          queue.current.shift();
          if (phrase) {
            provisional = ""; accepted = true; onTranscript(phrase);
          }
        }
      } catch (e) {
        if (!signal.aborted) { failed = errorText(e); stop.current?.(); }
      } finally { draining = false; finish(); }
    }
    if (retryOnly) { void drain(); return; }
    queue.current = [];
    let stream: MediaStream | undefined;
    let capture: MediaRecorder | undefined;
    let recognition: SpeechRecognitionLike | undefined;
    let locallyRecognizing = false;
    let finalLocalText = false;
    let localStopped: Promise<boolean> | undefined;
    let finishLocal: ((complete: boolean) => void) | undefined;
    let boundary: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let audio: AudioContext | undefined;
    function release() {
      clearTimeout(boundary); clearTimeout(deadline);
      if (recognition) {
        recognition.onend = null; recognition.onresult = null; recognition.onerror = null;
        try { recognition.abort(); } catch { /* It may already have stopped. */ }
      }
      stream?.getTracks().forEach(track => track.stop());
      if (audio) void audio.close().catch(() => {});
    }
    signal.addEventListener("abort", () => {
      stopped = true;
      if (capture?.state === "recording") capture.stop();
      release();
    }, {once:true});
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") throw new Error("Откройте Студию в браузере с доступом к микрофону.");
      const type = formats.find(format => MediaRecorder.isTypeSupported(format));
      if (!type) throw new Error("Браузер не поддерживает формат записи микрофона.");
      stream = await navigator.mediaDevices.getUserMedia({audio: true});
      if (signal.aborted) { stream.getTracks().forEach(track => track.stop()); return; }
      capture = new MediaRecorder(stream, {mimeType:type, audioBitsPerSecond:64000});
      let analyser: AnalyserNode | undefined;
      try {
        audio = new AudioContext();
        analyser = audio.createAnalyser();
        audio.createMediaStreamSource(stream).connect(analyser);
        void audio.resume().catch(() => {});
      } catch { /* MediaRecorder also works on browsers without a level meter. */ }
      const level = new Uint8Array(analyser?.fftSize || 0);
      let chunks: Blob[] = [];
      let bytes = 0;
      let startedAt = 0;
      let quietSince = 0;
      let digitalSilenceSamples = 0;
      let audible = false;
      function checkBoundary() {
        if (stopped || signal.aborted || capture?.state !== "recording") return;
        const now = performance.now();
        if (analyser && audio?.state === "running") {
          analyser.getByteTimeDomainData(level);
          if (level.some(value => value < 127 || value > 129)) audible = true;
          else digitalSilenceSamples++;
          const quiet = level.every(value => Math.abs(value - 128) < 6);
          quietSince = quiet ? quietSince || now : 0;
        }
        const elapsed = now - startedAt;
        if (locallyRecognizing && !provisional && elapsed >= 4000) {
          locallyRecognizing = false;
          recognition?.abort();
          setNotice("Диктовка через Студию. Говорите с паузами между фразами.");
        }
        // Feed the single worker one phrase at a time. While it is busy keep recording into the next phrase.
        if (!locallyRecognizing && !draining && !queue.current.length && elapsed >= 2000 && ((quietSince && now - quietSince >= 300) || elapsed >= 8000)) {
          capture.stop();
        } else boundary = setTimeout(checkBoundary, 150);
      }
      function beginPhrase() {
        chunks = []; bytes = 0; quietSince = 0; digitalSilenceSamples = 0; audible = false;
        startedAt = performance.now();
        capture!.start(400);
        boundary = setTimeout(checkBoundary, 300);
      }
      function end() {
        if (stopped) return;
        stopped = true;
        clearTimeout(boundary); clearTimeout(deadline);
        setState("processing"); setNotice("Завершаем диктовку…");
        if (locallyRecognizing && recognition) {
          localStopped = new Promise(resolve => {
            const timeout = setTimeout(() => resolve(false), 800);
            finishLocal = ok => { clearTimeout(timeout); resolve(ok); };
          });
          try { recognition.stop(); } catch { finishLocal?.(false); }
        }
        if (capture?.state === "recording") capture.stop();
      }
      stop.current = end;
      capture.ondataavailable = event => {
        if (event.data.size) { chunks.push(event.data); bytes += event.data.size; }
        if (bytes >= maxSize) end();
      };
      capture.onerror = () => { failed = "Микрофон прервал запись."; end(); };
      capture.onstop = async () => {
        if (signal.aborted) return;
        clearTimeout(boundary);
        const localComplete = localStopped && await localStopped && finalLocalText && provisional && !failed;
        if (signal.aborted) return;
        if (localComplete) { accepted = true; }
        else if (bytes > 0 && bytes <= maxSize && (audible || digitalSilenceSamples < 10)) {
          queue.current.push({id:crypto.randomUUID(), blob:new Blob(chunks, {type:capture!.mimeType})});
        } else if (bytes > maxSize) { failed = "Запись превысила ограничение размера."; stopped = true; }
        if (!stopped) beginPhrase();
        else { capturing = false; release(); }
        void drain(); finish();
      };
      // Only request on-device recognition. On other browsers phrases go to the Studio's own worker.
      const Speech = getSpeechRecognitionCtor();
      if (Speech) {
        try {
          recognition = new Speech();
          if ("processLocally" in recognition) {
            recognition.processLocally = true; recognition.lang = "ru-RU";
            recognition.continuous = true; recognition.interimResults = true;
            recognition.onresult = event => {
              if (signal.aborted || !locallyRecognizing) return;
              provisional = Array.from(event.results, result => result[0]?.transcript.trim()).filter(Boolean).join(" ");
              finalLocalText = Array.from(event.results).every(result => result.isFinal);
              onPartial(provisional);
            };
            const localEnded = (ok: boolean) => {
              finishLocal?.(ok && locallyRecognizing);
              locallyRecognizing = false;
              if (!stopped && !signal.aborted) setNotice("Диктовка через Студию. Говорите с паузами между фразами.");
            };
            recognition.onerror = () => localEnded(false);
            recognition.onend = () => localEnded(true);
            locallyRecognizing = true; recognition.start();
          }
        } catch { locallyRecognizing = false; }
      }
      capturing = true; beginPhrase(); setState("recording");
      setNotice(locallyRecognizing ? "Слушаю. Слова появляются в поле сообщения." : "Диктовка через Студию. Говорите с паузами между фразами.");
      deadline = setTimeout(end, 90000);
    } catch (e) {
      release();
      if (!signal.aborted) {
        failed = e instanceof DOMException && e.name === "NotAllowedError"
          ? "Разрешите доступ к микрофону в настройках браузера." : errorText(e);
        stopped = true; capturing = false; finish();
      }
    }
  }
  return <>
    <button type="button" data-testid="reel-dictation" aria-label={state === "recording" ? "Остановить диктовку" : "Продиктовать сообщение"}
      disabled={(disabled && state === "idle") || state === "processing" || state === "starting"}
      onClick={() => state === "recording" ? stop.current?.() : void start()}>
      {state === "recording" ? <><Square size={16}/> Стоп</> : <Mic size={18}/>}
    </button>
    {notice && <small role="status">{notice}</small>}
    {state === "idle" && retryable && <button type="button" disabled={disabled} onClick={() => void start(true)}>Повторить распознавание</button>}
  </>;
}
