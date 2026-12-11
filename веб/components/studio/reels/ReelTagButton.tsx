"use client";

import { useRef, useState } from "react";
import { Tag, X } from "lucide-react";
import { uniqueTags } from "./ReelFilters";
import styles from "./reel-gallery-card.module.css";

export type TagEditor = { catalog: string[]; save: (tags: string[]) => Promise<boolean> };

export function ReelTagButton({title,tags,editor}: {title:string;tags:string[];editor:TagEditor}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [shown,setShown] = useState(false);
  const [value,setValue] = useState("");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const selected = uniqueTags(value.split(","));
  return <>
    <button type="button" className={styles.tag} aria-label="Назначить теги" title="Назначить теги" onClick={()=>{
      setShown(true);setError("");setValue(tags.join(", "));dialog.current?.showModal();
    }}><Tag size={16} aria-hidden/></button>
    <dialog className={styles.tagDialog} ref={dialog} onClose={()=>setShown(false)} aria-label="Теги рилса">
      {shown && <form onSubmit={async event=>{
        event.preventDefault();
        if (busy) return;
        if (selected.length > 16 || selected.some(tag=>tag.length>40)) return setError("Можно выбрать до 16 тегов длиной до 40 символов.");
        setBusy(true);
        try {
          if (!await editor.save(selected)) throw new Error();
          dialog.current?.close();
        } catch { setError("Не удалось сохранить теги. Попробуйте ещё раз."); }
        finally { setBusy(false); }
      }}>
        <header><strong>Теги рилса</strong><button type="button" aria-label="Закрыть теги" onClick={()=>dialog.current?.close()}><X size={18}/></button></header>
        <p>{title}</p>
        <label>Теги через запятую<input maxLength={680} placeholder="Юмор, танцы" value={value} onChange={e=>setValue(e.target.value)}/></label>
        <div>{uniqueTags([...editor.catalog,...tags]).map(tag=>{
          const match = (name:string)=>name.toLowerCase()===tag.toLowerCase();
          const active = selected.some(match);
          return <button type="button" key={tag} aria-pressed={active} onClick={()=>setValue((active ? selected.filter(t=>!match(t)) : [...selected,tag]).join(", "))}>{tag}</button>;
        })}</div>
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={busy}>{busy?"Сохраняем…":"Сохранить теги"}</button>
      </form>}
    </dialog>
  </>;
}
