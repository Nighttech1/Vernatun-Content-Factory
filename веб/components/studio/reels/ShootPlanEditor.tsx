"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { productionRequest, errorText, ProductionError } from "../production/client";
import styles from "./edit-desk.module.css";

type ShotText = {text:string; scene:string; timing:string};
type Shot = ShotText & {id:string; done:boolean};
export type PlanProposal = {script:string; shots:ShotText[]};
type Plan = {revision:number; script:string; shots:Shot[]};
type Props = {cardId:string; csrf:string; visible:boolean; hasGenerated:boolean; proposal:PlanProposal | null; onApplied:() => void};

export function ShootPlanEditor({cardId, csrf, visible, hasGenerated, proposal, onApplied}:Props) {
  const base = "/cards/" + encodeURIComponent(cardId) + "/shoot-plan";
  const [initial,setInitial] = useState<Plan | null>(null);
  const [draft,setDraft] = useState<Plan | null>(null);
  const [busy,setBusy] = useState(false);
  const lock = useRef(false);
  const [conflict,setConflict] = useState(false);
  const [message,setMessage] = useState("");
  const dirty = !!draft && draft !== initial;
  const [attempt,setAttempt] = useState(0);
  const accept = useCallback((plan:Plan) => {setInitial(plan); setDraft(plan);},[]);
  useEffect(() => {
    if (!visible || initial) return;
    const controller = new AbortController();
    productionRequest<Plan>(base,{signal:controller.signal}).then(plan => {
      if (!controller.signal.aborted) {accept(plan); setMessage("");}
    }).catch(e => { if (!controller.signal.aborted) setMessage(errorText(e)); });
    return () => controller.abort();
  },[visible,initial,base,accept,attempt]);

  async function save(next:Plan, toggle?:Shot) {
    if (lock.current) return;
    lock.current=true; setBusy(true); setMessage("");
    try {
      const saved = await productionRequest<Plan>(base,{method:toggle ? "PATCH" : "PUT",
        body:JSON.stringify(toggle ? {shotId:toggle.id,done:toggle.done} : next)},csrf);
      accept(saved); setConflict(false); setMessage("Сценарий сохранён");
    } catch(e) {if (e instanceof ProductionError && e.status === 409) setConflict(true); setMessage(errorText(e));}
    finally {lock.current=false; setBusy(false);}
  }
  function updateShot(id:string,patch:Partial<Shot>) {
    if (draft) setDraft({...draft,shots:draft.shots.map(row => row.id === id ? {...row,...patch} : row)});
  }
  function importPlan(plan:PlanProposal) {
    if (!draft) return;
    const used = new Set<string>();
    const shots = plan.shots.map(row => {
      const matching = draft.shots.find(old => !used.has(old.id) && old.text === row.text && old.scene === row.scene && old.timing === row.timing);
      if (matching) {used.add(matching.id); return matching;}
      return {...row, id:crypto.randomUUID(), done:false};
    });
    setDraft({...draft,script:plan.script,shots});
    setMessage("Проверьте изменения и сохраните сценарий");
  }
  async function loadPlan(generated:boolean) {
    if (lock.current) return;
    lock.current=true; setBusy(true);
    try {
      const plan=await productionRequest<Plan>(base + (generated ? "?generated=1" : ""));
      if (generated) {
        if (plan.script || plan.shots.length) importPlan(plan);
        else setMessage("В завершённых этапах пока нет сценария и раскадровки");
      } else {accept(plan);setConflict(false);setMessage("Открыта последняя сохранённая версия");}
    } catch(e) {setMessage(errorText(e));}
    finally {lock.current=false;setBusy(false);}
  }
  return <section className={styles.plan} data-testid="reel-storyboard" aria-label="Съёмочный сценарий">
    {message && <p role="status">{message}</p>}
    {!draft ? message ? <button type="button" onClick={() => setAttempt(n=>n+1)}>Повторить загрузку</button> : <small>Загружаем сценарий…</small> : <>
      {conflict && <button type="button" disabled={busy} onClick={() => void loadPlan(false)}>Открыть сохранённую версию и заменить мои правки</button>}
      {hasGenerated && <button type="button" disabled={busy} onClick={() => void loadPlan(true)}>Подставить сценарий из производства</button>}
      {proposal && <button type="button" disabled={busy} onClick={() => {importPlan(proposal); onApplied();}}>Подставить предложение из чата</button>}
      <label>Текст сценария<textarea disabled={busy} rows={5} value={draft.script} maxLength={12000}
        onChange={e => setDraft({...draft,script:e.target.value})}/></label>
      <ol>{draft.shots.map((shot,i) => <li key={shot.id}>
        <div className={styles.shotHead}><strong>Кадр {i+1}</strong>
          <label><input type="checkbox" aria-label={`Кадр ${i+1} снят`} disabled={busy} checked={shot.done} onChange={e => {
            const changed = {...shot,done:e.target.checked};
            if (dirty) updateShot(shot.id,changed); else void save(draft,changed);
          }}/>Снят</label></div>
        <label>План<input aria-label={`План кадра ${i+1}`} value={shot.scene} disabled={busy} maxLength={300} onChange={e => updateShot(shot.id,{scene:e.target.value})}/></label>
        <label>Тайминг<input aria-label={`Тайминг кадра ${i+1}`} value={shot.timing} disabled={busy} placeholder="0:00–0:03" maxLength={100} onChange={e => updateShot(shot.id,{timing:e.target.value})}/></label>
        <label>Действие и реплика<textarea aria-label={`Описание кадра ${i+1}`} rows={2} value={shot.text} disabled={busy} maxLength={1000} onChange={e => updateShot(shot.id,{text:e.target.value})}/></label>
        <button type="button" disabled={busy} onClick={() => setDraft({...draft,shots:draft.shots.filter(row => row.id !== shot.id)})}>Убрать кадр</button>
      </li>)}</ol>
      <button type="button" disabled={busy || draft.shots.length >= 100} onClick={() => setDraft({...draft,shots:[...draft.shots,{id:crypto.randomUUID(),text:"",scene:"",timing:"",done:false}]})}>Добавить кадр</button>
      <button type="button" disabled={busy || !dirty} onClick={() => void save(draft)}>Сохранить сценарий</button>
      {dirty && <small>Есть несохранённые изменения</small>}
    </>}
  </section>;
}
