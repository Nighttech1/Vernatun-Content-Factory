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

function pcm16(blocks: Float32Array[], sampleRate:number) {
  const rate = 16000;
  const count = Math.floor(blocks.length * blocks[0].length * rate / sampleRate);
  const buffer = new ArrayBuffer(count * 2);
  const view = new DataView(buffer);
  // Blocks from the worklet have the same length. Average the samples within each output interval.
  const blockSize = blocks[0].length;
  for (let i = 0; i < count; i++) {
    const first = Math.floor(i * sampleRate / rate);
    const end = Math.max(first + 1,Math.floor((i+1) * sampleRate / rate));
    let sum = 0;
    for (let j=first; j<end; j++) sum += blocks[Math.floor(j / blockSize)][j % blockSize];
    const value = Math.max(-1,Math.min(1,sum / (end-first)));
    view.setInt16(i*2,Math.round(value*(value < 0 ? 32768 : 32767)),true);
  }
  return buffer;
}

export function ReelDictation({cardId, csrf, onTranscript, onPartial, disabled, onBusy}: Props) {
  const [state,setState] = useState<"idle"|"starting"|"recording"|"processing">("idle");
  const [notice,setNotice] = useState("");
  const [playback,setPlayback] = useState("");
  const [retryable,setRetryable] = useState(false);
  const [browserService,setBrowserService] = useState(true);
  const visible = useRef("");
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
    const timeout = setTimeout(abort,recording.preview ? 25000 : 60000);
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
    else if (!visible.current) onPartial("");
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
    setRetryable(false);
    if (!retry) {
      visible.current = "";
      onBusy(true); onPartial("");
    }
    function show(text:string) {
      if (!text || signal.aborted || session.current !== controller) return;
      visible.current = text;
      onPartial(text);
    }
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
    let startupNode: ScriptProcessorNode | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let ended = false;
    let localActive = false;
    let nativeText = "";
    let nativeAt = 0;
    let nativeBase = "";
    let restarts = 0;
    let interim: Promise<void> | undefined;
    let lastPreview: {id:string; acknowledged:Promise<void>} | undefined;
    let previousSnapshot = 0;
    let interimDisabled = false;
    const streamId = crypto.randomUUID();
    let sent = 0;
    let streamText = "";
    let streamFailed = false;
    let streaming: Promise<void> | undefined;
    const samples: Float32Array[] = [];

    // Send only new samples. At most one request is in flight, so a slow
    // connection coalesces blocks rather than dropping or reordering speech.
    async function flush(final:boolean) {
      if (streaming) await streaming;
      if (streamFailed || signal.aborted || !audio || (!samples.length && !sent)) return;
      if (!final && (ended || samples.length < 2)) return;
      const pcm = samples.length ? pcm16(samples.splice(0),audio.sampleRate) : new ArrayBuffer(2);
      const headers = {"Content-Type":"application/octet-stream","X-Speech-Offset":String(sent),"X-Speech-End":final?"1":"0"};
      const deadline = new AbortController();
      const abort = () => deadline.abort();
      signal.addEventListener("abort",abort,{once:true});
      const timeout = setTimeout(abort,7000);
      streaming = productionRequest<{text:string}>("/cards/"+encodeURIComponent(cardId)+"/live-speech/"+streamId,
        {method:"POST",headers,body:pcm,signal:deadline.signal},csrf).then(({text})=>{
          sent += pcm.byteLength;
          if (text.trim()) {
            streamText = text.trim();
            if (!nativeText || (performance.now()-nativeAt>2500 && streamText.length>nativeText.length)) show(streamText);
          }
        }).catch(()=>{streamFailed=true;}).finally(()=>{
          clearTimeout(timeout);
          signal.removeEventListener("abort",abort);
          streaming=undefined;
        });
      await streaming;
    }
    const chunks: Blob[] = [];
    const created = () => crypto.randomUUID();
    let started = 0;
    function release() {
      clearInterval(timer); clearTimeout(deadline);
      if (recognition) {
        recognition.onend = null; recognition.onerror = null; recognition.onresult = null;
        try { recognition.abort(); } catch {}
      }
      startupNode?.disconnect(); pcmNode?.disconnect(); sourceNode?.disconnect();
      if (audio && audio.state !== "closed") void audio.close().catch(() => {});
      stream?.getTracks().forEach(track => track.stop());
    }
    function end() {
      if (ended) return;
      ended = true; clearInterval(timer); clearTimeout(deadline);
      onBusy(false);
      setState("processing"); setNotice(visible.current ? "Уточняю последние слова…" : "Завершаю диктовку…");
      if (localActive && recognition) {
        try { recognition.stop(); } catch { localActive=false; }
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
        onBusy(false);
        stream?.getTracks().forEach(track=>track.stop());
        const finish = flush(true);
        // Give a final browser hypothesis a moment to arrive. Sending and
        // typing are already available, even if the server never replies.
        if (localActive) await new Promise(resolve=>setTimeout(resolve,300));
        if (!nativeText || performance.now()-nativeAt>2500) await finish;
        release();
        if (signal.aborted) return;
        const complete = nativeText && (performance.now()-nativeAt<=2500 || streamFailed || streamText.length<=nativeText.length) ? nativeText :
          (!streamFailed ? streamText : "");
        if (complete) {
          pending.current = null;
          settle(controller,complete,"Расшифровка добавлена в сообщение");
          return;
        }
        if (!blob.size || blob.size > maxSize) {
          settle(controller,"",blob.size ? "Запись слишком велика. Запишите более короткое сообщение." : "Микрофон не передал звук."); return;
        }
        setPlayback(URL.createObjectURL(blob));
        pending.current = {id:created(),blob,supersedes:lastPreview?.id};
        setState("processing"); setNotice(visible.current ? "Можно отправить текст. Уточняю окончание…" : "Распознаю запись в Студии…");
        await lastPreview?.acknowledged;
        if (!signal.aborted) await transcribeFinal(controller);
      };
      stop.current = end;
      pending.current = null; setPlayback("");
      started = performance.now();
      recorder.start(250);
      deadline = setTimeout(end,90000);
      stream.getAudioTracks().forEach(track => { track.onended = end; });
      setState("recording"); setNotice("Слушаю…");
      const Speech = getSpeechRecognitionCtor();
      function listen(device:boolean) {
        if (!Speech || ended || signal.aborted || (!device && !browserService)) return;
        try {
          const rec = new Speech();
          recognition = rec;
          if ("processLocally" in rec) rec.processLocally = device;
          rec.lang = "ru-RU"; rec.continuous = true; rec.interimResults = true;
          rec.onresult = event => {
            if (signal.aborted || recognition !== rec || !localActive) return;
            const words = Array.from(event.results,r=>r[0]?.transcript.trim()).filter(Boolean).join(" ");
            if (!words) return;
            nativeText = [nativeBase,words].filter(Boolean).join(" ");
            nativeAt = performance.now();
            restarts = 0;
            show(nativeText);
          };
          rec.onend = () => {
            if (recognition !== rec || !localActive) return;
            localActive = false;
            nativeBase = nativeText;
            if (!ended && restarts++ < 2) setTimeout(()=>listen(device),120);
          };
          rec.onerror = event => {
            if (recognition !== rec) return;
            localActive = false;
            nativeBase = nativeText;
            if (event.error === "not-allowed" || event.error === "service-not-allowed") return;
            if (device) listen(false);
            else if (event.error === "no-speech" && restarts++ < 2) setTimeout(()=>listen(false),150);
          };
          localActive = true;
          rec.start();
        } catch {
          localActive = false;
          if (device) listen(false);
        }
      }
      if (Speech) {
        try { listen("processLocally" in new Speech()); } catch { localActive=false; }
      }

      timer = setInterval(() => {
        if (ended || signal.aborted) return;
        const elapsed = performance.now()-started;
        if (!streamFailed && samples.length) {
          if (!streaming && (!localActive || nativeText || elapsed>=800)) void flush(false);
          return;
        }
        if (streaming || (sent && !streamFailed) || interim || interimDisabled || (localActive && nativeText)
          || elapsed < 2400 || elapsed - previousSnapshot < 4500) return;
        const blob = new Blob(chunks,{type:recorder?.mimeType || type || "audio/webm"});
        if (!blob.size || blob.size > maxSize) return;
        previousSnapshot = elapsed;
        let acknowledge = () => {};
        const acknowledged = new Promise<void>(resolve => { acknowledge = resolve; });
        const preview = {id:created(),acknowledged};
        lastPreview = preview;
        interim = read({id:preview.id,blob,preview:true},signal,acknowledge).then(text => {
          if (!nativeText && !streamText && !ended) show(text);
        }).catch(()=>{interimDisabled=true;}).finally(()=>{interim=undefined;});
      },250);
      try {
        audio = new AudioContext();
        const context = audio;
        void context.resume().catch(() => {});
        sourceNode = context.createMediaStreamSource(stream);
        // Keep the first syllables even on a cold network while the worklet loads.
        if (context.createScriptProcessor) {
          startupNode = context.createScriptProcessor(2048,1,1);
          startupNode.onaudioprocess = event => {
            if (!ended && !signal.aborted && !streamFailed && !pcmNode)
              samples.push(event.inputBuffer.getChannelData(0).slice());
          };
          sourceNode.connect(startupNode);
          startupNode.connect(context.destination);
        }
        await context.audioWorklet.addModule("/audio/reel-dictation-pcm.js");
        if (ended || signal.aborted) return;
        pcmNode = new AudioWorkletNode(context,"reel-dictation-pcm",{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1]});
        pcmNode.port.onmessage = event => {
          if (!ended && !signal.aborted && !streamFailed) samples.push(event.data);
        };
        sourceNode.connect(pcmNode); pcmNode.connect(context.destination);
        if (startupNode) {
          sourceNode.disconnect(startupNode);
          startupNode.disconnect();
          startupNode.onaudioprocess = null;
        }
      } catch { if (!startupNode) streamFailed=true; }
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
    {state === "processing" && <button type="button" onClick={()=>{
      session.current?.abort(); session.current=null; stop.current=null;
      if (visible.current) onTranscript(visible.current);
      setState("idle"); setNotice(""); onBusy(false); setRetryable(!visible.current && !!pending.current);
    }}>{visible.current ? "Оставить текст" : "Отменить"}</button>}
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
