"use client";

import { ReelPublicationMetrics } from "./ReelPublicationMetrics";
import Link from "next/link";
import { useEffect, useState } from "react";
import { openProductionSession, productionRequest } from "@/components/studio/production/client";
import { findStudioModule } from "@/components/studio/modules";
import { useStudioStore } from "@/lib/studio-store";

type Snapshot = {cards: number; assets: number; stages: {id: string; label: string; count: number}[]};

export function AnalyticsShell({moduleId, formatId, label}: {moduleId: string; formatId?: string; label?: string}) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [message, setMessage] = useState("");
  const customModules = useStudioStore(s => s.customModules);
  const hydrate = useStudioStore(s => s.hydrateCustomModules);
  useEffect(() => { void hydrate(); }, [hydrate]);
  useEffect(() => {
    if (!formatId) return;
    const controller = new AbortController();
    const signal = controller.signal;
    async function load() {
      try {
        const session = await openProductionSession(signal);
        if (!session.authenticated) throw new Error("Для просмотра статистики войдите в Студию.");
        const data = await productionRequest<Snapshot>("/analytics/" + encodeURIComponent(formatId!), {signal});
        if (!signal.aborted) setSnapshot(data);
      } catch (error) {
        if (!signal.aborted) setMessage(error instanceof Error ? error.message : "Не удалось загрузить аналитику.");
      }
    }
    void load();
    return () => controller.abort();
  }, [formatId]);
  const title = label || findStudioModule(moduleId, customModules)?.label || moduleId;
  return <section data-testid="analytics-shell" className="mx-auto grid w-full max-w-5xl gap-6 pb-12">
    <header>
      <Link className="text-sm text-[var(--text-muted)] hover:underline" href={"/studio/" + encodeURIComponent(moduleId)}>← В модуль</Link>
      <h1 className="mt-3 text-3xl font-semibold">Аналитика · {title}</h1>
    </header>
    <div data-testid="analytics-dashboard" data-module-id={moduleId}>
      {snapshot ? <>
        <dl className="grid grid-cols-2 gap-3">
          {([["Карточки в студии",snapshot.cards],["Загруженные материалы",snapshot.assets]] as const).map(([name,value]) =>
            <div key={name} className="rounded-xl border border-[var(--border-glass)] bg-[var(--bg-elevated)] p-4">
              <dt className="text-sm text-[var(--text-muted)]">{name}</dt><dd className="mt-1 text-3xl font-semibold">{value}</dd>
            </div>)}
        </dl>
        <h2 className="mb-3 mt-6 text-xl font-semibold">Запуск этапов</h2>
        <table className="w-full text-left text-sm"><thead><tr><th scope="col">Этап производства</th><th scope="col" className="text-right">Карточек</th></tr></thead>
          <tbody>{snapshot.stages.map(stage => <tr key={stage.id} className="border-b border-[var(--border-glass)]">
            <td className="py-2">{stage.label}</td><td className="text-right tabular-nums">{stage.count}</td>
          </tr>)}</tbody></table>
      </> : <p role="status">{message || (formatId ? "Загружаем статистику…" : "Для этого модуля пока нет источника статистики.")}</p>}
    </div>
    {formatId === "custom-reels" && <ReelPublicationMetrics/>}
  </section>;
}
