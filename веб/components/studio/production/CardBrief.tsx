"use client";

import { MarkdownDocument } from "@/components/studio/documents/MarkdownDocument";

import { useEffect, useState } from "react";
import { productionRequest, type LinkRef } from "./client";
import styles from "./production.module.css";

export function CardBrief({brief, tags, links, busy, onSave}: {brief: string; tags?: string[]; links: LinkRef[]; busy: boolean; onSave: (patch: object) => Promise<boolean>}) {
  const [draftText, setDraft] = useState<string | null>(null);
  const [draftLinks, setReferences] = useState<LinkRef[] | null>(null);
  const [draftTags, setDraftTags] = useState<string | null>(null);
  const [catalog,setCatalog] = useState<string[]>([]);
  const isReel = tags !== undefined;
  useEffect(() => {
    if (!isReel) return;
    const controller = new AbortController();
    productionRequest<{tags:string[]}>("/prototypes/tags",{signal:controller.signal})
      .then(result=>{if (!controller.signal.aborted) setCatalog(result.tags);}).catch(()=>{});
    return ()=>controller.abort();
  },[isReel]);
  const tagText = draftTags ?? (tags || []).join(", ");
  const nextTags = tagText.split(",").map(tag=>tag.trim().replace(/^#+/, "").trim()).filter(Boolean);
  const draft = draftText ?? brief;
  const references = draftLinks ?? links;
  const [saved, setSaved] = useState(false);
  const [validation, setValidation] = useState("");
  const dirty = (draftTags !== null && JSON.stringify(nextTags) !== JSON.stringify(tags)) || brief !== draft || JSON.stringify(links) !== JSON.stringify(references);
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
    if (nextTags.length > 16 || nextTags.some(tag=>Array.from(tag).length>40)) {
      setValidation("До 16 тегов, каждый длиной до 40 символов."); return;
    }
    const ok = await onSave({...((draft !== brief) && {brief:draft}), ...(draftLinks !== null && {links:rows}), ...(draftTags !== null && {tags:nextTags})});
    if (ok) { setDraftTags(null); setReferences(null); setDraft(null); setSaved(true); setValidation(""); }
  }
  return <form onSubmit={e => {e.preventDefault(); void save();}} className={styles.brief}>
    <label>Творческое задание<textarea disabled={busy} value={draft} maxLength={12000} rows={3} onChange={e => {setDraft(e.target.value); setSaved(false);}} placeholder="Что должна получить аудитория клуба?"/></label>
    {draft.trim() && <details><summary>Предпросмотр задания</summary><MarkdownDocument>{draft}</MarkdownDocument></details>}
    {isReel && <>
      <label>Теги рилса через запятую<input disabled={busy} value={tagText} onChange={e=>{setDraftTags(e.target.value);setSaved(false);}} placeholder="Армения, культура"/></label>
      {catalog.length > 0 && <label>Добавить тег из каталога<select disabled={busy} value="" onChange={e=>{if(e.target.value) {setDraftTags([...nextTags,e.target.value].join(", "));setSaved(false);}}}><option value="">Выберите тег</option>{catalog.filter(t=>!nextTags.some(n=>n.toLocaleLowerCase()===t.toLocaleLowerCase())).map(t=><option key={t}>{t}</option>)}</select></label>}
    </>}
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
