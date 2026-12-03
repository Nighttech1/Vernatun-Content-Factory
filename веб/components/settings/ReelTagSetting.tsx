"use client";

import { Check, Pencil, Plus, Trash2, X } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { errorText, productionRequest } from "../studio/production/client";

const actionClass = "inline-flex min-h-10 min-w-10 items-center justify-center rounded-md border border-[var(--border-glass)] px-2 disabled:opacity-50";
const inputClass = "min-h-10 min-w-0 flex-1 rounded-md border border-[var(--border-glass)] bg-[var(--bg-elevated)] px-2";

export function ReelTagSetting({csrf}: {csrf:string}) {
  const [tags, setTags] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [newTag, setNewTag] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [replacement, setReplacement] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    productionRequest<{tags:string[]}>("/prototypes/tags", {signal:controller.signal})
      .then(data => {if (!controller.signal.aborted) setTags(data.tags);})
      .catch(cause => {if (!controller.signal.aborted) setError(errorText(cause));})
      .finally(() => {if (!controller.signal.aborted) setLoading(false);});
    return () => controller.abort();
  }, [csrf,attempt]);

  async function save(method:"POST"|"PATCH"|"DELETE", name:string, newName?:string) {
    if (saving || !name.trim()) return;
    setSaving(true);
    setStatus("");
    setError("");
    try {
      const result = await productionRequest<{tags:string[]}>("/prototypes/tags", {
        method, body:JSON.stringify({name,newName}),
      },csrf);
      setTags(result.tags);
      if (method === "POST") setNewTag("");
      setEditing(null);
      setDeleting(null);
      setStatus(method === "DELETE" ? "Тег удалён" : method === "PATCH" ? "Тег переименован" : "Тег сохранён");
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  }
  function create(e:FormEvent) {e.preventDefault(); void save("POST",newTag);}
  return <section data-testid="settings-reel-tags" aria-label="Теги рилсов" className="grid min-w-0 gap-3 rounded-lg border border-[var(--border-glass)] bg-[var(--bg-card)] p-3">
    <h3 className="text-sm font-semibold">Теги рилсов</h3>
    <form onSubmit={create} className="flex min-w-0 gap-2">
      <input aria-label="Название нового тега" className={inputClass} value={newTag} maxLength={40} placeholder="Новый тег" onChange={e=>setNewTag(e.target.value)}/>
      <button type="submit" aria-label="Создать тег" className={actionClass} disabled={loading || saving || !newTag.trim()}><Plus size={17} aria-hidden/></button>
    </form>
    {loading ? <p role="status">Загружаем теги…</p> : tags.length > 0 && <ul className="grid max-h-80 gap-1 overflow-y-auto">
      {tags.map(tag => <li key={tag} className="min-w-0 rounded-md border border-[var(--border-glass)] px-2 py-1">
        {editing === tag ? <form className="flex min-w-0 items-center gap-1" onSubmit={e=>{e.preventDefault();void save("PATCH",tag,replacement);}}>
          <input autoFocus aria-label="Новое название тега" className={inputClass} value={replacement} maxLength={40} onChange={e=>setReplacement(e.target.value)}/>
          <button type="submit" className={actionClass} aria-label="Сохранить название" disabled={saving || !replacement.trim()}><Check size={16}/></button>
          <button type="button" className={actionClass} aria-label="Отменить переименование" disabled={saving} onClick={()=>setEditing(null)}><X size={16}/></button>
        </form> : deleting === tag ? <div className="flex flex-wrap items-center gap-2">
          <span className="grow text-sm">Удалить «{tag}» со всех рилсов?</span>
          <button type="button" className={actionClass} disabled={saving} onClick={()=>void save("DELETE",tag)}>Удалить</button>
          <button type="button" className={actionClass} aria-label="Отменить удаление" disabled={saving} onClick={()=>setDeleting(null)}><X size={16}/></button>
        </div> : <div className="flex items-center gap-1">
          <span className="min-w-0 grow break-words">{tag}</span>
          <button type="button" className={actionClass} aria-label={`Переименовать тег «${tag}»`} disabled={saving} onClick={()=>{setDeleting(null);setEditing(tag);setReplacement(tag);}}><Pencil size={15}/></button>
          <button type="button" className={actionClass} aria-label={`Удалить тег «${tag}»`} disabled={saving} onClick={()=>{setEditing(null);setDeleting(tag);}}><Trash2 size={15}/></button>
        </div>}
      </li>)}
    </ul>}
    {error ? <div role="alert">{error} <button type="button" className="underline" onClick={()=>setAttempt(n=>n+1)}>Обновить список</button></div> :
      status && <small role="status">{status}</small>}
  </section>;
}
