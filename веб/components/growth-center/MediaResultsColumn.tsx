"use client";
import { usePublishedReels, matchesPublication, ReelReceipt } from "./PublishedReels";

import { useEffect, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import Link from "next/link";
import { instagramPostKey, type MediaResults, type MediaCounts } from "@/lib/growth-center/media-results";
import type { WorkspaceCard } from "@/lib/growth-center/workspace-model";
import styles from "./workspace.module.css";
import resultStyles from "./media-results.module.css";

const metrics = [
  ["likes", "Лайки"], ["views", "Просмотры"], ["reposts", "Репосты"], ["saves", "Сохранения"],
] as const satisfies ReadonlyArray<readonly [keyof MediaCounts, string]>;
const number = new Intl.NumberFormat("ru-RU");
const stamp = new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Moscow", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function MediaResultsColumn({ cards, onOpen, showConfirmed }: { showConfirmed?: boolean; cards: WorkspaceCard[]; onOpen: (id: string) => void }) {
  const published = cards.filter(card => card.publication);
  const measurements = usePublishedReels();
  const confirmed = !showConfirmed ? [] : measurements.filter(r=>!published.some(c=>matchesPublication(r,c)));
  const reduced = useReducedMotion();
  const [data, setData] = useState<MediaResults | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let busy = false;
    const refresh = async () => {
      if (document.visibilityState === "hidden" || busy) return;
      busy = true;
      try {
        const response = await fetch("/api/growth-workspace/insights", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw Error();
        const next = await response.json();
        if (!controller.signal.aborted) { setData(next); setFailed(false); }
      } catch { if (!controller.signal.aborted) setFailed(true); }
      finally { busy = false; }
    };
    void refresh();
    const timer = window.setInterval(refresh, 30000);
    document.addEventListener("visibilitychange", refresh);
    return () => { controller.abort(); window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, []);
  return <section className={styles.column} data-testid="growth-column-result" aria-label="Результат">
    <h3>Результат<span>{published.length + confirmed.length}</span></h3>
    <div className={styles.columnBody} tabIndex={0} role="region" aria-label="Результаты публикаций">
      {confirmed.map(r=><ReelReceipt key={r.analyticsId} reel={r}/>)}
      {failed && <p className={styles.cardMeta} role="status">Не удалось обновить результаты.</p>}
      {data?.status === "unconfigured" && <Link className={styles.publication} href="/settings#settings-insights">Подключить статистику Instagram ↗</Link>}
      {data?.status === "forbidden" && <p className={styles.cardMeta}>Instagram отклонил доступ к статистике.</p>}
      {data?.status === "unavailable" && <p className={styles.cardMeta}>Сбой обновления. Показан последний доступный замер.</p>}
      {published.length === 0 && confirmed.length === 0 && <p className={styles.emptyColumn}>Пока нет подтверждённых публикаций</p>}
      {published.map(card => {
        const key = instagramPostKey(card.publication!.url);
        const live = key && data && Object.prototype.hasOwnProperty.call(data.records, key) ? data.records[key] : undefined;
        const saved = measurements.find(r=>matchesPublication(r,card));
        const record = live && saved ? (!saved.measuredAt || live.measuredAt >= saved.measuredAt ? live : saved) : live ?? saved;
        return <motion.article key={card.id} className={styles.card} data-testid={`growth-result-${card.id}`}
          initial={false} animate={{ opacity: 1 }} layout={reduced ? false : "position"} transition={{ duration: reduced ? 0 : .2 }}>
          <button type="button" className={styles.cardTitle} onClick={() => onOpen(card.id)}>{card.title}</button>
          <dl className={resultStyles.metrics}>{metrics.map(([metric, label]) => <div key={metric}>
            <dt>{label}</dt><dd>{record?.[metric] == null ? <span aria-label="Нет данных">—</span> : number.format(record[metric])}</dd>
          </div>)}</dl>
          <p className={styles.cardMeta}>{record?.measuredAt ? "Замер " + stamp.format(new Date(record.measuredAt)) + " МСК" :
            key ? "Статистика публикации пока недоступна" : "Для статистики нужна ссылка на публикацию в Instagram"}</p>
        </motion.article>;
      })}
    </div>
  </section>;
}
