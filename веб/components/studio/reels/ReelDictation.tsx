"use client";

import { useEffect, useRef, useState } from "react";
import { Mic, Square } from "lucide-react";
import { errorText, productionRequest } from "../production/client";

type Result = {id:string;status:string;text?:string;error?:string};
type Props = {cardId:string; csrf:string; onTranscript:(text:string)=>void; disabled:boolean; onBusy:(busy:boolean)=>void};
const maxSize = 3 * 1024 * 1024;

export function ReelDictation({cardId, csrf, onTranscript, disabled, onBusy}:Props) {
  const [state,setState] = useState<"idle"|"starting"|"recording"|"processing">("idle");
  const [notice,setNotice] = useState("");
  const session = useRef<AbortController | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const microphone = useRef<MediaStream | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const retry = useRef<{id:string;blob:Blob}|null>(null);
  useEffect(() => () => {
    session.current?.abort();
    clearTimeout(timer.current);
    if (recorder.current?.state === "recording") recorder.current.stop();
    microphone.current?.getTracks().forEach(track => track.stop());
  },[]);
  async function transcribe(recording:{id:string;blob:Blob}, signal:AbortSignal) {
    const endpoint = "/cards/" + encodeURIComponent(cardId) + "/dictation/" + recording.id;
    setState("processing"); setNotice("Распознаём запись…");
    try {
      let result = await productionRequest<Result>(endpoint,{method:"POST",headers:{"Content-Type":recording.blob.type.split(";")[0]},body:recording.blob,signal},csrf);
      while (["running","queued","retrying"].includes(result.status)) {
        await new Promise(resolve => setTimeout(resolve,1500));
        if (signal.aborted) return;
        result = await productionRequest<Result>(endpoint,{signal});
      }
      if (signal.aborted) return;
      if (!result.text?.trim()) {retry.current=null; throw new Error(result.error || "Речь не распознана. Попробуйте записать ещё раз.");}
      onTranscript(result.text.trim()); retry.current=null; setNotice("Расшифровка добавлена в сообщение");
    } catch (e) {if (!signal.aborted) setNotice(errorText(e));}
    finally {if (!signal.aborted) {setState("idle"); session.current=null; onBusy(false);}}
  }

  async function record() {
    if (recorder.current?.state === "recording") {recorder.current.stop();return;}
    if (session.current) return;
    const controller = new AbortController();
    session.current=controller;
    onBusy(true); setNotice(""); setState("starting");
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") throw new Error("Для записи откройте Студию в браузере с доступом к микрофону.");
      const type=["audio/webm;codecs=opus","audio/mp4","audio/ogg;codecs=opus","audio/webm"].find(t => MediaRecorder.isTypeSupported(t));
      if (!type) throw new Error("Браузер не поддерживает формат записи микрофона.");
      const stream=await navigator.mediaDevices.getUserMedia({audio:true});
      if (controller.signal.aborted) {stream.getTracks().forEach(t=>t.stop());return;}
      microphone.current=stream;
      const capture = new MediaRecorder(stream,{mimeType:type,audioBitsPerSecond:64000});
      recorder.current=capture;
      const chunks:BlobPart[]=[];
      let length=0;
      capture.ondataavailable = e => {chunks.push(e.data);length+=e.data.size; if (length>=maxSize && capture.state==="recording") capture.stop();};
      capture.onstop = () => {
        clearTimeout(timer.current); stream.getTracks().forEach(t=>t.stop()); microphone.current=null; recorder.current=null;
        if (controller.signal.aborted) return;
        if (!length || length>maxSize) {session.current=null;setState("idle"); onBusy(false);setNotice("Не удалось сохранить запись. Запишите короткое сообщение ещё раз.");return;}
        const file={id:crypto.randomUUID(),blob:new Blob(chunks,{type:capture.mimeType})};
        retry.current=file;
        void transcribe(file,controller.signal);
      };
      capture.start(500);
      setState("recording"); setNotice("Идёт запись. Нажмите «Стоп», когда закончите.");
      timer.current=setTimeout(()=>{if(capture.state==="recording") capture.stop();},90000);
    } catch(e) {
      if (!controller.signal.aborted) {
        microphone.current?.getTracks().forEach(track=>track.stop()); session.current=null;setState("idle");onBusy(false);
        setNotice(e instanceof DOMException && e.name==="NotAllowedError" ? "Разрешите доступ к микрофону в настройках браузера." : errorText(e));
      }
    }
  }
  return <>
    <button type="button" data-testid="reel-dictation" aria-label={state === "recording" ? "Остановить диктовку" : "Продиктовать сообщение"}
      disabled={(disabled && state === "idle") || state === "processing" || state === "starting"} onClick={record}>
      {state==="recording" ? <><Square size={16}/> Стоп</> : <Mic size={18}/>}
    </button>
    {notice && <small role="status">{notice}</small>}
    {state === "idle" && retry.current && <button type="button" disabled={disabled} onClick={()=>{
      const pending=retry.current;
      if (!pending || session.current) return;
      session.current=new AbortController();onBusy(true);void transcribe(pending,session.current.signal);
    }}>Повторить распознавание</button>}
  </>;
}
