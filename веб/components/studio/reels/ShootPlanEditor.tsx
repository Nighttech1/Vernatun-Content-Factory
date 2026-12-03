"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { FileText } from "lucide-react";
import { productionApi, productionRequest, errorText } from "../production/client";
import { ReelStoryApproval } from "./ReelStoryApproval";
import styles from "./edit-desk.module.css";

type Shot = {id: string; text: string; scene: string; timing: string; done: boolean};
type Plan = {revision: number; script: string; shots: Shot[]};
type Props = {cardId: string; csrf: string; visible: boolean; revisionKey: string};

export function ShootPlanEditor({cardId, csrf, visible, revisionKey}: Props) {
  const base = "/cards/" + encodeURIComponent(cardId) + "/shoot-plan";
  const [plan, setPlan] = useState<Plan | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt(n=>n+1),[]);
  const sequence = useRef(0);
  const changing = useRef(false);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const active = ++sequence.current;
    productionRequest<Plan>(base, {signal:controller.signal}).then(next => {
      if (!controller.signal.aborted && active === sequence.current) {
        setPlan(next);
        setMessage("");
      }
    }).catch(error => {
      if (!controller.signal.aborted && active === sequence.current) setMessage(errorText(error));
    });
    return () => controller.abort();
  }, [visible, base, revisionKey, attempt]);

  async function mark(shot: Shot) {
    if (changing.current) return;
    changing.current = true;
    ++sequence.current;
    setSaving(true);
    try {
      const next = await productionRequest<Plan>(base, {
        method:"PATCH", body:JSON.stringify({shotId:shot.id, done:!shot.done}),
      }, csrf);
      setPlan(next);
      setMessage("");
    } catch (error) { setMessage(errorText(error)); }
    finally { changing.current = false; setSaving(false); }
  }

  return <section className={styles.plan} data-testid="reel-storyboard" aria-label="Съёмочный сценарий">
    {message && <p role="alert">{message} <button type="button" onClick={() => setAttempt(n => n + 1)}>Обновить</button></p>}
    {!plan ? !message && <p role="status">Загружаем сценарий…</p> : !plan.script && !plan.shots.length ?
      <p>Попросите руководителя Reels написать сценарий в чате.</p> :
      <article className={styles.document} data-testid="reel-script-markdown">
        <header><FileText size={16} aria-hidden/><a href={productionApi + base + ".md"} download="Сценарий.md">Сценарий.md</a></header>
        {plan.script && <div className={styles.markdown}><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml
          disallowedElements={["img","input"]}>{plan.script}</ReactMarkdown></div>}
        {!!plan.shots.length && <section className={styles.shots} aria-label="План съёмки">
          <h3>План съёмки</h3>
          <ol>{plan.shots.map((shot, i) => <li key={shot.id}>
            <label><input type="checkbox" aria-label={`Кадр ${i + 1} снят`} checked={shot.done}
              disabled={saving || !csrf} onChange={() => void mark(shot)}/>
              <strong>Кадр {i + 1}</strong>{shot.timing && <span>{shot.timing}</span>}
            </label>
            {shot.scene && <h4>{shot.scene}</h4>}
            {shot.text && <p>{shot.text}</p>}
          </li>)}</ol>
        </section>}
      </article>}
    <ReelStoryApproval key={cardId} cardId={cardId} csrf={csrf} visible={visible} revisionKey={revisionKey + "/" + (plan?.revision ?? "")} onChange={reload}/>
  </section>;
}
