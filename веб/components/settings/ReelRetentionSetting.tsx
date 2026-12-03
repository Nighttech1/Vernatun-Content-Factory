"use client";

import { useEffect, useRef, useState } from "react";
import { ReelTagSetting } from "./ReelTagSetting";
import Link from "next/link";
import { errorText, openProductionSession, productionRequest } from "../studio/production/client";

export function ReelRetentionSetting() {
  const [days, setDays] = useState<number | null>(null);
  const [csrf, setCsrf] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const writer = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    setError("");
    setSaved(false);
    setCsrf(null);
    setLocked(false);
    async function load() {
      const session = await openProductionSession(signal);
      if (signal.aborted) return;
      if (!session.authenticated || !session.csrfToken) {
        setLocked(true);
        return;
      }
      const result = await productionRequest<{retentionDays:number}>("/prototypes/settings", {signal});
      if (!signal.aborted) {
        setDays(result.retentionDays);
        setCsrf(session.csrfToken);
      }
    }
    load().catch(err => { if (!signal.aborted) setError(errorText(err)); });
    return () => { controller.abort(); writer.current?.abort(); };
  }, [attempt]);

  async function save(retentionDays: number) {
    if (!csrf || writer.current) return;
    const controller = new AbortController();
    writer.current = controller;
    setSaving(true);
    setSaved(false);
    setError("");
    try {
      await productionRequest("/prototypes", {
        method:"PATCH", body:JSON.stringify({retentionDays}), signal:controller.signal,
      }, csrf);
      if (!controller.signal.aborted) {setDays(retentionDays); setSaved(true);}
    } catch (err) {
      if (!controller.signal.aborted) setError(errorText(err));
    } finally {
      writer.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return <><div className="grid gap-2 rounded-lg border border-[var(--border-glass)] bg-[var(--bg-card)] p-3">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <label htmlFor="reel-retention-days" className="text-sm font-semibold">Хранить подборку</label>
      <select id="reel-retention-days" data-testid="settings-reel-retention" value={days ?? ""}
        disabled={!csrf || saving} onChange={e => void save(Number(e.currentTarget.value))}
        className="min-h-11 rounded-md border border-[var(--border-glass)] bg-[var(--bg-elevated)] px-3 text-sm">
        {days === null && <option value="">—</option>}
        {[30, 60, 90].map(value => <option key={value} value={value}>{value} дней</option>)}
      </select>
    </div>
    <p className="text-sm text-[var(--text-muted)]">Срок отсчитывается с добавления в подборку. Свои и закреплённые рилсы сохраняются. Начало разбора закрепляет рилс.</p>
    {locked && <p><Link className="underline" href="/studio/custom-reels">Открыть Студию для входа</Link></p>}
    {error ? <div role="alert">{error} <button type="button" className="underline" onClick={() => setAttempt(n => n+1)}>Повторить</button></div> :
      (saving || saved) && <small role="status">{saving ? "Сохраняем…" : "Срок хранения сохранён"}</small>}
  </div>{csrf && <ReelTagSetting csrf={csrf}/>}</>;
}
