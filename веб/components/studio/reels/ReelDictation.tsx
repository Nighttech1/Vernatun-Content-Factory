"use client";

import { useEffect, useRef, useState } from "react";
import { Mic, Square, SlidersHorizontal } from "lucide-react";
import { errorText, productionRequest } from "../production/client";
import { getSpeechRecognitionCtor, type SpeechRecognitionLike } from "../workspace/speech-recognition";

type Result = {status: string; text?: string; error?: string; errorCode?: string};
type Recording = {id: string; blob: Blob; preview?: boolean; supersedes?: string};
type Props = {
  cardId: string; csrf: string; disabled: boolean; onBusy: (busy: boolean) => void;
  onPartial: (text: string) => void; onTranscript: (text: string) => void;
};
const maxSize = 3 * 1024 * 1024;
const formats = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus", "audio/webm"];

function wavSnapshot(blocks: Float32Array[], sampleRate: number, length: number) {
  const rate = 16000;
  const count = Math.floor(length * rate / sampleRate);
  const buffer = new ArrayBuffer(44 + count * 2);
  const view = new DataView(buffer);
  const tag = (offset: number, value: string) => Array.from(value).forEach((c,i) => view.setUint8(offset + i,c.charCodeAt(0)));
  tag(0,"RIFF"); view.setUint32(4,buffer.byteLength - 8,true); tag(8,"WAVE"); tag(12,"fmt ");
  view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,1,true);
  view.setUint32(24,rate,true); view.setUint32(28,rate * 2,true); view.setUint16(32,2,true);
  view.setUint16(34,16,true); tag(36,"data"); view.setUint32(40,count * 2,true);
  // Blocks from the worklet have the same length. Average the samples within each output interval.
  const blockSize = blocks[0].length;
  for (let i = 0; i < count; i++) {
    const first = Math.floor(i * sampleRate / rate);
    const end = Math.max(first + 1,Math.floor((i+1) * sampleRate / rate));
    let sum = 0;
    for (let j=first; j<end; j++) sum += blocks[Math.floor(j / blockSize)][j % blockSize];
    const value = Math.max(-1,Math.min(1,sum / (end-first)));
    view.setInt16(44+i*2,Math.round(value*(value < 0 ? 32768 : 32767)),true);
  }
  return new Blob([buffer],{type:"audio/wav"});
}

export function ReelDictation({cardId, csrf, onTranscript, onPartial, disabled, onBusy}: Props) {
  const [state,setState] = useState<"idle"|"starting"|"recording"|"processing">("idle");
  const [notice,setNotice] = useState("");
  const [playback,setPlayback] = useState("");
  const [retryable,setRetryable] = useState(false);
  const [browserService,setBrowserService] = useState(true);
  const session = useRef<AbortController | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const pending = useRef<Recording | null>(null);
  useEffect(() => () => { session.current?.abort(); }, []);
  useEffect(() => () => { if (playback) URL.revokeObjectURL(playback); }, [playback]);
  useEffect(() => { try { setBrowserService(localStorage.getItem("studio.reel.browserSpeech") !== "0"); } catch {} }, []);

  async function read(recording: Recording, sessionSignal: AbortSignal, onPosted?: () => void) {
    const controller = new AbortController();
    const {signal} = controller;
    const abort = () => controller.abort();
    sessionSignal.addEventListener("abort",abort,{once:true});
    if (sessionSignal.aborted) abort();
    const timeout = setTimeout(abort,recording.preview ? 70000 : 150000);
    try {
      const endpoint = "/cards/" + encodeURIComponent(cardId) + "/dictation/" + recording.id;
      const headers = new Headers({"Content-Type":recording.blob.type.split(";")[0]});
      if (recording.preview) headers.set("X-Dictation-Preview","1");
      if (recording.supersedes) headers.set("X-Dictation-Supersedes",recording.supersedes);
      let result = await productionRequest<Result>(endpoint,{method:"POST",signal,headers,body:recording.blob},csrf).finally(onPosted);
      let delay = 600;
      while (["queued","running","retrying"].includes(result.status)) {
        await new Promise(resolve => setTimeout(resolve,delay));
        signal.throwIfAborted();
        result = await productionRequest<Result>(endpoint,{signal});
        delay = Math.min(delay * 1.3,1800);
      }
      if (result.errorCode === "no_dictation_speech") return "";
      if (!result.text?.trim()) {
        recording.id = crypto.randomUUID();
        throw new Error(result.error || "Студия не получила расшифровку.");
      }
      return result.text.trim();
    } catch (error) {
      if (signal.aborted && !sessionSignal.aborted) throw new Error("Распознавание заняло слишком много времени. Запись сохранена для повтора.");
      throw error;
    } finally {
      clearTimeout(timeout); sessionSignal.removeEventListener("abort",abort);
    }
  }

  function settle(controller: AbortController, text: string, message: string) {
    if (controller.signal.aborted || session.current !== controller) return;
    if (text) onTranscript(text);
    else onPartial("");
    session.current = null; stop.current = null;
    setState("idle"); onBusy(false); setRetryable(Boolean(pending.current)); setNotice(message);
  }

  async function transcribeFinal(controller: AbortController) {
    const recording = pending.current;
    if (!recording) return;
    try {
      const text = await read(recording,controller.signal);
      if (controller.signal.aborted) return;
      if (text) pending.current = null;
      else recording.id = crypto.randomUUID();
      settle(controller,text,text ? "Расшифровка добавлена в сообщение" : "В записи не удалось разобрать речь. Можно прослушать её и повторить.");
    } catch (e) {
      settle(controller,"",errorText(e));
    }
  }

  async function start(retry = false) {
    if (session.current) return;
    const controller = new AbortController();
    const {signal} = controller;
    session.current = controller;
    setRetryable(false); onBusy(true); onPartial("");
    if (retry && pending.current) {
      setState("processing"); setNotice("Распознаём сохранённую запись…");
      await transcribeFinal(controller);
      return;
    }
    setState("starting"); setNotice("Включаем микрофон…");
    let stream: MediaStream | undefined;
    let recorder: MediaRecorder | undefined;
    let audio: AudioContext | undefined;
    let recognition: SpeechRecognitionLike | undefined;
    let sourceNode: MediaStreamAudioSourceNode | undefined;
    let pcmNode: AudioWorkletNode | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let ended = false;
    let localActive = false;
    let nativeText = "";
    let nativeFinal = false;
    let waitNative: ((ok: boolean) => void) | undefined;
    let nativeStop: Promise<boolean> | undefined;
    let interim: Promise<void> | undefined;
    let lastPreview: {id:string; speechAt:number; coversSpeech:boolean; acknowledged:Promise<void>; text?:string} | undefined;
    let lastSpeechAt = 0;
    let pcmStartDelay = 0;
    let previousSnapshot = 0;
    let interimDisabled = false;
    let spoken = false;
    let length = 0;
    const samples: Float32Array[] = [];
    const chunks: Blob[] = [];
    const created = () => crypto.randomUUID();
    let started = 0;
    function release() {
      clearInterval(timer); clearTimeout(deadline);
      if (recognition) {
        recognition.onend = null; recognition.onerror = null; recognition.onresult = null;
        try { recognition.abort(); } catch {}
      }
      pcmNode?.disconnect(); sourceNode?.disconnect();
      if (audio && audio.state !== "closed") void audio.close().catch(() => {});
      stream?.getTracks().forEach(track => track.stop());
    }
    function end() {
      if (ended) return;
      ended = true; clearInterval(timer); clearTimeout(deadline);
      setState("processing"); setNotice("Завершаем диктовку…");
      if (localActive && recognition) {
        nativeStop = new Promise(resolve => {
          const timeout = setTimeout(() => resolve(false),1000);
          waitNative = complete => { clearTimeout(timeout); resolve(complete); };
        });
        try { recognition.stop(); } catch { waitNative?.(false); }
      }
      if (recorder?.state === "recording") recorder.stop();
    }
    signal.addEventListener("abort",() => {
      ended = true;
      if (recorder?.state === "recording") recorder.stop();
      release();
    },{once:true});

    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined")
        throw new Error("Откройте Студию в браузере с доступом к микрофону.");
      stream = await navigator.mediaDevices.getUserMedia({audio:true});
      if (signal.aborted) { release(); return; }
      const type = formats.find(format => MediaRecorder.isTypeSupported(format));
      recorder = new MediaRecorder(stream,{...(type ? {mimeType:type} : {}),audioBitsPerSecond:64000});
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = () => end();
      recorder.onstop = async () => {
        if (signal.aborted) return;
        ended = true; clearInterval(timer); clearTimeout(deadline);
        const blob = new Blob(chunks,{type:recorder?.mimeType || type || "audio/webm"});
        if (blob.size) setPlayback(URL.createObjectURL(blob));
        const localComplete = nativeStop && await nativeStop && nativeFinal && nativeText;
        release();
        if (signal.aborted) return;
        if (localComplete) {
          pending.current = null; settle(controller,nativeText,"Расшифровка добавлена в сообщение"); return;
        }
        if (!blob.size || blob.size > maxSize) {
          settle(controller,"",blob.size ? "Запись слишком велика. Запишите более короткое сообщение." : "Микрофон не передал звук."); return;
        }
        pending.current = {id:created(),blob,supersedes:lastPreview?.id};
        setState("processing"); setNotice("Распознаём полную запись…");
        const preview = lastPreview;
        // A complete WAV snapshot already contains all voiced samples if only silence followed.
        if (preview && audio && preview.coversSpeech && preview.speechAt === lastSpeechAt && length-lastSpeechAt >= audio.sampleRate*0.45) {
          await interim;
          if (signal.aborted) return;
          if (preview.text) {
            pending.current = null; settle(controller,preview.text,"Расшифровка добавлена в сообщение"); return;
          }
        }
        // If the phrase continued, replace its unfinished preview instead of waiting for two recognitions.
        await preview?.acknowledged;
        if (!signal.aborted) await transcribeFinal(controller);
      };
      stop.current = end;
      pending.current = null; setPlayback("");
      started = performance.now();
      recorder.start(250);
      deadline = setTimeout(end,90000);
      stream.getAudioTracks().forEach(track => { track.onended = end; });
      setState("recording"); setNotice("Слушаю. Студия покажет текст первой фразы во время записи.");

      try {
        audio = new AudioContext();
        const context = audio;
        void context.resume().catch(() => {});
        sourceNode = context.createMediaStreamSource(stream);
        await context.audioWorklet.addModule("/audio/reel-dictation-pcm.js");
        if (ended || signal.aborted) return;
        pcmNode = new AudioWorkletNode(context,"reel-dictation-pcm",{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1]});
        pcmNode.port.onmessage = event => {
          if (ended || signal.aborted) return;
          const block: Float32Array = event.data;
          if (!samples.length) pcmStartDelay = performance.now()-started - block.length/context.sampleRate*1000;
          samples.push(block); length += block.length;
          if (block.some(value => Math.abs(value) > 0.002)) { spoken = true; lastSpeechAt = length; }
        };
        sourceNode.connect(pcmNode); pcmNode.connect(context.destination);
      } catch { /* Encoded MediaRecorder slices still carry a WebM/MP4 prefix on supported browsers. */ }
      if (ended || signal.aborted) return;
      const Speech = getSpeechRecognitionCtor();
      if (Speech) {
        function listen(device: boolean) {
          if (!Speech || ended || signal.aborted || (!device && !browserService)) return;
          const rec = new Speech();
          recognition = rec;
          if ("processLocally" in rec) rec.processLocally = device;
          rec.lang = "ru-RU"; rec.continuous = true; rec.interimResults = true;
          rec.onresult = event => {
            if (signal.aborted || recognition !== rec || !localActive) return;
            nativeText = Array.from(event.results,r => r[0]?.transcript.trim()).filter(Boolean).join(" ");
            nativeFinal = !!nativeText && Array.from(event.results).every(r => r.isFinal);
            if (nativeText) onPartial(nativeText);
          };
          rec.onend = () => {
            if (recognition === rec) { waitNative?.(localActive); localActive = false; }
          };
          rec.onerror = event => {
            if (recognition !== rec) return;
            waitNative?.(false); localActive = false;
            if (device && browserService && event.error !== "not-allowed" && !ended && !signal.aborted) {
              rec.onresult = null; rec.onend = null; rec.onerror = null;
              try { listen(false); } catch { localActive = false; }
            }
          };
          localActive = true; rec.start();
        }
        try { listen("processLocally" in new Speech()); } catch { localActive = false; }
      }
      timer = setInterval(() => {
        if (ended || signal.aborted) return;
        const elapsed = performance.now() - started;
        if (interim || interimDisabled || (localActive && nativeText) || elapsed < 2750 || elapsed - previousSnapshot < 2750) return;
        let blob: Blob;
        let coversSpeech = false;
        if (samples.length && audio) {
          if ((!spoken && pcmStartDelay <= 150) || length < audio.sampleRate * 2 || lastPreview?.speechAt === lastSpeechAt) return;
          if (pcmStartDelay <= 150) {
            blob = wavSnapshot(samples,audio.sampleRate,length);
            coversSpeech = true;
          } else {
            // MediaRecorder started before the worklet loaded. Preserve words spoken during that gap.
            blob = new Blob(chunks,{type:recorder?.mimeType || type || "audio/webm"});
            coversSpeech = length-lastSpeechAt >= audio.sampleRate*0.6;
          }
        } else blob = new Blob(chunks,{type:recorder?.mimeType || type || "audio/webm"});
        if (!blob.size || blob.size > maxSize) return;
        previousSnapshot = elapsed;
        let acknowledge = () => {};
        const acknowledged = new Promise<void>(resolve => { acknowledge = resolve; });
        const preview: NonNullable<typeof lastPreview> = {id:created(),speechAt:lastSpeechAt,coversSpeech,acknowledged};
        lastPreview = preview;
        interim = read({id:preview.id,blob,preview:true},signal,acknowledge).then(text => {
          preview.text = text;
          if (!signal.aborted && !ended && text && !(localActive && nativeText)) onPartial(text);
        }).catch(() => { interimDisabled = true; }).finally(() => { interim = undefined; });
      },250);
    } catch (e) {
      release();
      settle(controller,"",e instanceof DOMException && e.name === "NotAllowedError" ? "Разрешите доступ к микрофону в настройках браузера." : errorText(e));
    }
  }

  return <>
    <button type="button" data-testid="reel-dictation" aria-label={state === "recording" ? "Остановить диктовку" : "Продиктовать сообщение"}
      disabled={(disabled && state === "idle") || state === "processing" || state === "starting"}
      onClick={() => state === "recording" ? stop.current?.() : void start()}>
      {state === "recording" ? <><Square size={16}/> Стоп</> : <Mic size={18}/>}
    </button>
    {notice && <small role="status">{notice}</small>}
    {playback && <audio controls preload="metadata" src={playback} aria-label="Прослушать свою запись"/>}
    {state === "idle" && retryable && <button type="button" disabled={disabled} onClick={() => void start(true)}>Повторить распознавание</button>}
    {state === "idle" && <button type="button" aria-label="Распознавание речи в браузере"
      aria-pressed={browserService} title={browserService ? "Распознавание в браузере включено. Использовать только Студию" : "Разрешить распознавание речи сервисом браузера"}
      onClick={() => {
        const enabled = !browserService;
        setBrowserService(enabled);
        try { localStorage.setItem("studio.reel.browserSpeech",enabled ? "1" : "0"); } catch {}
      }}><SlidersHorizontal size={16} aria-hidden/></button>}
  </>;
}
