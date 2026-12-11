"use client";

import { useEffect, useState, type FormEvent } from "react";
import { errorText, openProductionSession, productionRequest } from "../studio/production/client";

type Folder = {url: string; revision: number};

export function ReelFolderSetting() {
  const [attempt, setAttempt] = useState(0);
  const [csrf, setCsrf] = useState("");
  const [folder, setFolder] = useState<Folder>();
  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    setError("");
    setCsrf("");
    setSaved(false);
    void (async () => {
      const session = await openProductionSession(signal);
      if (!session.csrfToken) throw new Error("Войдите в Студию, чтобы выбрать папку.");
      const result = await productionRequest<Folder>("/reel-folder", {signal});
      if (signal.aborted) return;
      setFolder(result);
      setUrl(result.url);
      setCsrf(session.csrfToken);
    })().catch(err => {if (!signal.aborted) setError(errorText(err));});
    return () => controller.abort();
  }, [attempt]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!csrf || !folder || saving) return;
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const result = await productionRequest<Folder>("/reel-folder", {
        method:"PATCH", body:JSON.stringify({url, revision:folder.revision}),
      }, csrf);
      setFolder(result);
      setUrl(result.url);
      setSaved(true);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return <form onSubmit={save} className="grid min-w-0 gap-2 rounded-lg border border-[var(--border-glass)] bg-[var(--bg-card)] p-3">
    <label htmlFor="reel-folder-url" className="text-sm font-semibold">Папка исходников на Google Диске</label>
    <p className="text-sm text-[var(--text-muted)]">Вставьте ссылку на папку с видео, аудио и фото. Она будет общей для всех рилсов. Чтобы отключить импорт, очистите поле и сохраните.</p>
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <input id="reel-folder-url" type="url" placeholder="https://drive.google.com/drive/folders/…"
        className="min-h-11 min-w-0 flex-[1_1_240px] rounded-md border border-[var(--border-glass)] bg-[var(--bg-elevated)] px-3 text-sm"
        value={url} disabled={!csrf || saving} onChange={e => {setUrl(e.target.value); setError(""); setSaved(false);}}/>
      <button type="submit" className="min-h-11 rounded-md border border-[var(--border-glass)] px-3 text-sm font-semibold disabled:opacity-60"
        disabled={!csrf || saving || url.trim() === folder?.url}>{saving ? "Сохраняем…" : "Сохранить папку"}</button>
    </div>
    {folder?.url && <a className="text-sm underline" href={folder.url} target="_blank" rel="noreferrer">Открыть сохранённую папку</a>}
    {error && <div role="alert">{error} <button type="button" className="underline" onClick={() => setAttempt(n => n+1)}>Обновить настройки</button></div>}
    {saved && <small role="status">{folder?.url ? "Папка сохранена" : "Папка отключена"}</small>}
  </form>;
}
