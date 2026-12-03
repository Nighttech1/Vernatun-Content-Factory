"use client";

import {useEffect, useRef, useState} from "react";
import ReactMarkdown from "react-markdown";
import {errorText, productionRequest} from "../production/client";
import styles from "./edit-desk.module.css";

type Story = {
  managed:boolean; version:number; approvedAt?:string; stage?:string;
  job?:{id:string; status:string; error?:string};
  director?:{shootingSheet:string; veoPrompt:string};
};

const working = (story:Story) => !!story.job && ["queued","running","retrying","preparing"].includes(story.job.status);

export function ReelStoryApproval({cardId,csrf,visible,revisionKey,onChange}: {
  cardId:string; csrf:string; visible:boolean; revisionKey:string; onChange:()=>void;
}) {
  const path = "/cards/" + encodeURIComponent(cardId) + "/story";
  const [story,setStory] = useState<Story|null>(null);
  const [error,setError] = useState("");
  const [sending,setSending] = useState(false);
  const [attempt,setAttempt] = useState(0);
  const last = useRef("");
  const serial = useRef(0);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const sequence = ++serial.current;
    let timer:ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const next = await productionRequest<Story>(path,{signal:controller.signal});
        if (controller.signal.aborted || serial.current !== sequence) return;
        setStory(next);
        setError("");
        const signature = [cardId,next.version,next.approvedAt,!!next.director].join("/");
        if (next.managed && signature !== last.current) {
          last.current = signature;
          onChange();
        }
        if (working(next)) timer = setTimeout(load,3000);
      } catch (e) {
        if (!controller.signal.aborted && sequence === serial.current) setError(errorText(e));
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  },[path,cardId,visible,revisionKey,attempt,onChange]);

  async function change() {
    if (!story || sending) return;
    const sequence = ++serial.current;
    setSending(true);
    try {
      const command = story.version ? {action:"approve",version:story.version} : {action:"generate"};
      const next = await productionRequest<Story>(path,{
        method:"POST",body:JSON.stringify({...command,requestId:crypto.randomUUID()}),
      },csrf);
      if (sequence === serial.current) {
        setStory(next);
        setError("");
        setAttempt(n=>n+1);
      }
    } catch (e) { if (sequence === serial.current) setError(errorText(e)); }
    finally {setSending(false);}
  }

  if (!visible || (!story?.managed && !error)) return null;
  const pending = story && working(story);
  return <section className={styles.storyApproval} aria-label="Согласование сценария">
    {error && <p role="alert">{error} <button type="button" onClick={()=>setAttempt(n=>n+1)}>Обновить</button></p>}
    {story?.managed && <>
      <p aria-live="polite">{story.stage}{story.version > 0 && " · версия "+story.version}</p>
      {!story.director && <button type="button" disabled={!csrf || sending || !!pending} onClick={()=>void change()}>
        {pending ? (story.approvedAt ? "Готовим съёмочный лист…" : "Пишем сценарий…")
          : !story.version ? "Подготовить сценарий" : story.approvedAt ? "Повторить подготовку листа" : "Согласовать сценарий"}
      </button>}
      {story.job && !pending && !story.director && ["failed","invalid_result","cancelled","waiting_material"].includes(story.job.status)
        && <p role="status">{story.job.error || "Задание не завершилось. Подготовку можно повторить."}</p>}
      {story.director && <>
        <details><summary>Съёмочный лист</summary><div className={styles.markdown}>
          <ReactMarkdown skipHtml disallowedElements={["img","input"]}>{story.director.shootingSheet}</ReactMarkdown>
        </div></details>
        <details><summary>Промпт Gemini / Veo</summary><p className={styles.veoText}>{story.director.veoPrompt}</p></details>
      </>}
    </>}
  </section>;
}
