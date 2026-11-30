"use client";

import { useState } from "react";
import type { LinkRef } from "./client";
import styles from "./production.module.css";

export function CardBrief({brief, links, busy, onSave}: {brief: string; links: LinkRef[]; busy: boolean; onSave: (patch: object) => Promise<boolean>}) {
  const [draftText, setDraft] = useState<string | null>(null);
  const [draftLinks, setReferences] = useState<LinkRef[] | null>(null);
  const draft = draftText ?? brief;
  const references = draftLinks ?? links;
  const [saved, setSaved] = useState(false);
  const [validation, setValidation] = useState("");
  const dirty = brief !== draft || JSON.stringify(links) !== JSON.stringify(references);
  function update(i: number, patch: Partial<LinkRef>) {
    setReferences(references.map((row, index) => index === i ? {...row, ...patch} : row));
    setSaved(false); setValidation("");
  }
  async function save() {
    const rows = references.map(ref => ({url: ref.url.trim(), comment: ref.comment.trim()}));
    if (rows.some(ref => {
      try {
        const url = new URL(ref.url);
        return url.protocol !== "https:" || !!url.port || !!url.username || !!url.password || !/(^|\.)(instagram\.com|tiktok\.com|youtube\.com|youtu\.be)$/.test(url.hostname);
      } catch { return true; }
    })) {setValidation("Добавьте HTTPS-ссылку на Instagram, TikTok или YouTube."); return;}
    const ok = await onSave({brief: draft, links: rows});
    if (ok) { setReferences(null); setDraft(null); setSaved(true); setValidation(""); }
  }
  return <form onSubmit={e => {e.preventDefault(); void save();}} className={styles.brief}>
    <label>Творческое задание<textarea disabled={busy} value={draft} maxLength={12000} rows={3} onChange={e => {setDraft(e.target.value); setSaved(false);}} placeholder="Что должна получить аудитория клуба?"/></label>
    {references.map((ref, i) => <div className={styles.reference} key={i}>
      <label>Ссылка на референс<input disabled={busy} required type="url" value={ref.url} onChange={e => update(i, {url: e.target.value})} maxLength={2000}/></label>
      <label>Комментарий владельца<input disabled={busy} value={ref.comment} onChange={e => update(i, {comment: e.target.value})} maxLength={12000}/></label>
      <button type="button" disabled={busy} onClick={() => {setReferences(references.filter((_, index) => index !== i)); setSaved(false);}} aria-label={`Убрать ссылку ${i+1}`}>Убрать</button>
    </div>)}
    <div className={styles.actions}>
      <button type="button" disabled={busy || references.length >= 32} onClick={() => {setReferences([...references, {url:"",comment:""}]); setSaved(false);}}>Добавить ссылку</button>
      <button type="submit" disabled={!dirty || busy}>Сохранить задание и ссылки</button>
      {saved && !dirty && <span role="status">Сохранено</span>}
      {dirty && <span>Есть несохранённые изменения</span>}
    </div>
    {validation && <p role="alert" className={styles.error}>{validation}</p>}
  </form>;
}
