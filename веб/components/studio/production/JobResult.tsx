"use client";

import { MarkdownDocument } from "@/components/studio/documents/MarkdownDocument";
import { MarkdownFilePreview } from "../documents/MarkdownFilePreview";
import Image from "next/image";
import type { ReactNode } from "react";
import { driveUrl, privateMediaUrl, type Job, type Stage } from "./client";
import { DriveVideoCover } from "./DriveVideoCover";
import styles from "./production.module.css";

export function fieldsOf(job?: Job): Record<string, unknown> {
  const data = job?.result?.data;
  return data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : {};
}

const columnLabels: Record<string, string> = {
  time: "Время", timecode: "Таймкод", shot: "Кадр", dialogue: "Реплика", action: "Действие",
  criterion: "Критерий", observation: "Наблюдение", role: "Ответственный", requirement: "Что исправить",
  start: "Начало", end: "Конец", text: "Текст", speaker: "Участник", source: "Источник", url: "Ссылка",
  metric: "Показатель", value: "Значение", observedAt: "Дата проверки", title: "Название", description: "Описание", verified: "Проверено",
};
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function valueView(value: unknown, depth = 0): ReactNode {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "Да" : "Нет";
  if (typeof value === "number") return value.toLocaleString("ru-RU");
  if (typeof value === "string") {
    const vocabulary: Record<string,string> = {likes:"Отметки «Нравится»",views:"Просмотры",shares:"Репосты",saves:"Сохранения",comments:"Комментарии",ACCEPT:"Принято",REWORK:"На доработку",BLOCKED:"Ожидает проверки"};
    if (vocabulary[value]) return vocabulary[value];
    const url = driveUrl(value);
    return url ? <a href={url} rel="noopener noreferrer" target="_blank">Открыть в Google Drive</a> : <MarkdownDocument>{value}</MarkdownDocument>;
  }
  if (depth > 5) return <code>{JSON.stringify(value)}</code>;
  if (Array.isArray(value)) {
    if (!value.length) return "—";
    if (value.every(isRecord)) {
      const keys = Array.from(new Set(value.flatMap(row => Object.keys(row))));
      return <div className={styles.tableScroll} tabIndex={0} aria-label="Таблица результата"><table>
        <thead><tr>{keys.map(k => <th key={k} scope="col">{columnLabels[k] || k}</th>)}</tr></thead>
        <tbody>{value.map((row, i) => <tr key={i}>{keys.map(k => <td key={k}>{valueView(row[k], depth + 1)}</td>)}</tr>)}</tbody>
      </table></div>;
    }
    return <ul>{value.map((item, i) => <li key={i}>{valueView(item, depth + 1)}</li>)}</ul>;
  }
  if (isRecord(value)) return <dl>{Object.entries(value).map(([key, v]) =>
    <div key={key}><dt>{columnLabels[key] || key}</dt><dd>{valueView(v, depth + 1)}</dd></div>)}</dl>;
  return "—";
}

export function JobResult({stage, job}: {stage: Stage; job: Job}) {
  const fields = fieldsOf(job);
  const outputs = stage.outputs.filter(item => fields[item.key] !== undefined && fields[item.key] !== null && fields[item.key] !== "");
  return <div className={styles.result}>
    {outputs.length > 0 && <dl>{outputs.map(item => <div key={item.key}><dt>{item.label}</dt><dd>{valueView(fields[item.key])}</dd></div>)}</dl>}
    {(job.artifacts || []).map(file => {
      const download = !(job.type.startsWith("reel_") && file.mimeType === "video/mp4") && privateMediaUrl(file.downloadUrl);
      const preview = privateMediaUrl(file.url);
      return <div className={styles.artifact} key={file.name}>
        {file.driveVideo && !job.type.startsWith("reel_") && <DriveVideoCover href={file.driveVideo.driveUrl} cover={file.coverUrl} title={file.name}/>}
        {preview && file.mimeType === "image/png" && <Image src={preview} width={540} height={540} alt={file.name} unoptimized />}
        {preview && file.mimeType === "video/mp4" && !job.type.startsWith("reel_") && <video controls playsInline preload="metadata" src={preview} aria-label={file.name}/>}
        {(preview || download) && (/^text\/(?:x-)?markdown(?:;|$)/i.test(file.mimeType) || /\.(?:md|markdown)$/i.test(file.name)) &&
          <MarkdownFilePreview url={(preview || download) as string} name={file.name}/>}
        {download && <a href={download} download>Скачать {file.name}</a>}
      </div>;
    })}
  </div>;
}
