"use client";

import { useEffect, useState } from "react";
import { privateMediaUrl, type Job } from "./client";
import styles from "./production.module.css";

type TechnicalReport = {sha256?: string; decoded?: boolean; status?: string; width?: number; height?: number; fps?: number; duration?: number; videoCodec?: string; audioCodec?: string};

export function MasterInspection({job, expectedHash}: {job: Job; expectedHash: unknown}) {
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<TechnicalReport | null>(null);
  const [error, setError] = useState("");
  const artifact = job.artifacts?.find(file => file.name === "qa.json");
  const url = privateMediaUrl(artifact?.url);
  useEffect(() => {
    if (!open || !url) return;
    const controller = new AbortController();
    async function load() {
      setError("");
      try {
        const response = await fetch(url!, {signal: controller.signal, cache:"no-store", credentials:"same-origin"});
        if (!response.ok) throw new Error();
        const data = await response.json() as TechnicalReport;
        if (!expectedHash || data.sha256 !== expectedHash) throw new Error();
        if (!controller.signal.aborted) setReport(data);
      } catch {
        if (!controller.signal.aborted) setError("Не удалось подтвердить отчёт для этой версии мастера.");
      }
    }
    void load();
    return () => controller.abort();
  }, [open, url, expectedHash]);
  if (!url) return null;
  return <details onToggle={event => setOpen(event.currentTarget.open)}><summary>Техническая проверка мастера</summary>
    {report ? <div className={styles.result}><dl>
      <div><dt>Результат</dt><dd>{report.decoded && report.status === "technical_checks_passed" ? "Файл декодирован и проверен" : "Требуется проверка"}</dd></div>
      <div><dt>Параметры</dt><dd>{[report.width && report.height && `${report.width} × ${report.height}`, report.fps && `${report.fps} FPS`,
        report.duration && `${report.duration.toFixed(1)} с`, report.videoCodec, report.audioCodec].filter(Boolean).join(" · ")}</dd></div>
      <div><dt>SHA-256</dt><dd><code>{report.sha256}</code></dd></div>
    </dl></div> : <p role="status">{error || "Читаем отчёт…"}</p>}
    {privateMediaUrl(artifact?.downloadUrl) && <a href={privateMediaUrl(artifact?.downloadUrl)} download>Скачать отчёт проверки</a>}
  </details>;
}
