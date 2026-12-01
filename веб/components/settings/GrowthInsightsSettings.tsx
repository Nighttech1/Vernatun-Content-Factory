"use client";

import { useEffect, useState, type FormEvent } from "react";
import { openDevelopmentWorkspace } from "@/components/growth-center/openDevelopmentWorkspace";
import { INSIGHTS_INTERVALS, type InsightsInterval, type MediaResults } from "@/lib/growth-center/media-results";

const endpoint = "/api/growth-workspace/insights";
const intervals: Record<InsightsInterval, string> = { 15: "Каждые 15 минут", 60: "Каждый час", 360: "Каждые 6 часов", 1440: "Каждые сутки" };
const statusLabels: Record<MediaResults["status"], string> = {
  ready: "Последняя проверка завершена", pending: "Ожидаем первый замер", unconfigured: "Требуется подключение профессионального аккаунта Instagram на сервере",
  forbidden: "Проверьте права профессионального аккаунта в Meta", unavailable: "Не удалось получить статистику Instagram",
};
export function GrowthInsightsSettings() {
  const [state, setState] = useState<(MediaResults & { publicDevelopment?: boolean; csrfToken: string | null }) | null>(null);
  const [secret, setSecret] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch(endpoint, { cache: "no-store", signal: controller.signal }).then(async response => {
      if (!response.ok) throw Error();
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (data.publicDevelopment && !data.csrfToken) data.csrfToken = await openDevelopmentWorkspace();
      if (!controller.signal.aborted) setState(data);
    }).catch(() => { if (!controller.signal.aborted) setMessage("Настройки временно недоступны."); });
    return () => controller.abort();
  }, []);

  async function unlock(event: FormEvent) {
    event.preventDefault();
    if (busy || !state) return;
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch("/api/growth-workspace/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret }) });
      if (!res.ok) throw Error();
      const { csrfToken } = await res.json();
      setState({ ...state, csrfToken });
    } catch { setMessage("Доступ не открыт. Проверьте код владельца."); }
    finally { setSecret(""); setBusy(false); }
  }
  async function save(intervalMinutes: InsightsInterval) {
    if (!state?.csrfToken || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(endpoint, { method: "PUT", headers: { "Content-Type": "application/json", "X-Growth-CSRF": state.csrfToken }, body: JSON.stringify({ intervalMinutes }) });
      if (response.status === 401 || response.status === 403) setState({ ...state, csrfToken: null });
      if (!response.ok) throw Error();
      setState({ ...state, intervalMinutes });
      setMessage("Частота обновления сохранена.");
    } catch { setMessage("Не удалось сохранить частоту."); }
    finally { setBusy(false); }
  }
  return <section id="settings-insights" className="scroll-mt-24 grid gap-3 rounded-xl border border-[var(--border-glass)] bg-[var(--bg-elevated)] p-4">
    <h2 className="text-lg font-semibold">Статистика публикаций Instagram</h2>
    {state && <>
      <label className="flex flex-wrap items-center gap-3">Обновление результатов
        <select className="rounded-lg bg-[var(--bg-card)] px-3 py-2" data-testid="growth-insights-frequency" value={state.intervalMinutes}
          disabled={busy || !state.csrfToken} onChange={e => void save(Number(e.target.value) as InsightsInterval)}>
          {INSIGHTS_INTERVALS.map(n => <option key={n} value={n}>{intervals[n]}</option>)}
        </select>
      </label>
      <p className="text-sm text-[var(--text-muted)]">{statusLabels[state.status]}{state.attemptedAt && " · " + new Date(state.attemptedAt).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" }) + " МСК"}</p>
      {!state.publicDevelopment && !state.csrfToken && <form onSubmit={unlock} className="flex flex-wrap items-center gap-2">
        <label>Код владельца <input autoComplete="current-password" className="rounded-lg bg-[var(--bg-card)] px-3 py-2" type="password" value={secret} onChange={e => setSecret(e.target.value)} required maxLength={1024}/></label>
        <button type="submit" disabled={busy || !secret} className="rounded-lg border px-3 py-2">Открыть настройки</button>
      </form>}
    </>}
    <span aria-live="polite" className="text-sm">{message}</span>
  </section>;
}
