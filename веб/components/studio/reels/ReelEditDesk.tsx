"use client";

import { useEffect, useRef, useState } from "react";
import { MonitorPlay, Paperclip } from "lucide-react";
import { AssetUpload } from "../production/AssetUpload";
import { driveUrl, errorText, privateMediaUrl, productionRequest, type Card } from "../production/client";
import { ReferenceChat } from "./ReferenceChat";
import { embedUrl } from "./embed";
import { SourceMonitor, type MonitorSource } from "./SourceMonitor";
import styles from "./edit-desk.module.css";

type Props = {card: Card; csrf: string; onExpired: () => void; refresh: () => Promise<void>; useReply: (text: string) => void};
type PrototypeChoice = {id: string; title: string; url: string};
type WorkingFile = {file: File; url: string; assetId?: string};
const outputLabels: Record<string,string> = {
  reel_rough_cut:"Черновой монтаж", reel_motion:"Версия с анимацией", reel_render:"Мастер", reel_revision:"Обновлённый мастер",
};
const outputDate = new Intl.DateTimeFormat("ru-RU",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit",timeZone:"Europe/Moscow"});

export function ReelEditDesk({card, csrf, onExpired, refresh, useReply}: Props) {
  const [references, setReferences] = useState<PrototypeChoice[]>([]);
  const [listError, setListError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [selectedKey, select] = useState("");
  const [uploadRole, setUploadRole] = useState<"footage" | "reference">("footage");
  const [local, setLocal] = useState<WorkingFile | null>(null);
  const playhead = useRef(0);
  const [view, setView] = useState<"both" | "chat" | "video">("both");

  useEffect(() => {
    const update = () => setAttempt(n => n + 1);
    const visible = () => { if (!document.hidden) update(); };
    window.addEventListener("studio-reel-prototypes-changed", update);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("studio-reel-prototypes-changed", update);
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    productionRequest<{items: PrototypeChoice[]}>("/prototypes", {signal:controller.signal})
      .then(data => { if (!controller.signal.aborted) { setReferences(data.items); setListError(""); } })
      .catch(error => { if (!controller.signal.aborted) setListError(errorText(error)); });
    return () => controller.abort();
  }, [attempt]);
  const objectUrl = local?.url;
  useEffect(() => () => { if (objectUrl) URL.revokeObjectURL(objectUrl); }, [objectUrl]);

  function preview(file: File | null) {
    const video = file && (file.type.startsWith("video/") || /\.(mov|mp4|m4v|mkv|webm)$/i.test(file.name));
    setLocal(video ? {file, url:URL.createObjectURL(file)} : null);
    if (video) select("local");
  }
  const own: MonitorSource[] = card.assets.flatMap(asset => {
    if (!asset.mime.startsWith("video/") || (local?.assetId === asset.id)) return [];
    const original = driveUrl(asset.driveVideo?.driveUrl);
    const native = privateMediaUrl(asset.url);
    return [{key:asset.id, title:asset.name, assetId:asset.id, native, original, embed:original ? embedUrl(original) || undefined : undefined}];
  });
  if (local) own.unshift({key:"local", title:local.file.name, native:local.url, assetId:local.assetId});
  const results: MonitorSource[] = [...card.jobs].sort((a,b) => b.createdAt.localeCompare(a.createdAt)).flatMap(job => {
    if (job.status !== "succeeded" || !outputLabels[job.type]) return [];
    const native = privateMediaUrl(job.playbackUrl);
    const original = driveUrl(job.driveVideo?.driveUrl);
    if (!native && !original) return [];
    return [{key:"job-"+job.id, jobId:job.id, title:outputLabels[job.type] + " · " + outputDate.format(new Date(job.createdAt)),
      native, original, embed:original ? embedUrl(original) || undefined : undefined}];
  });
  const newest = results[0]?.key;
  const previousOutput = useRef(newest);
  useEffect(() => {
    if (newest && newest !== previousOutput.current) select(newest);
    previousOutput.current = newest;
  }, [newest]);
  const refs: MonitorSource[] = references.map(r => ({key:"ref-"+r.id, title:r.title, referenceId:r.id, original:r.url, embed:embedUrl(r.url) || undefined}));
  const originating = refs.find(r => card.id === "prototype-" + r.referenceId);
  const selected = [...results, ...own, ...refs].find(s => s.key === selectedKey) || results[0] || own[0] || originating;
  // A changed source has a new time origin even before metadata or a timeupdate arrives.
  const nativeUrl = selected?.native;
  useEffect(() => { playhead.current = 0; }, [selected?.key, nativeUrl]);

  const attachments = <details className={styles.attach}>
    <summary data-testid="reel-edit-uploads"><Paperclip size={16}/> Материалы</summary>
    <div className={styles.sources}>
      <label>Видео в мониторе
        <select aria-label="Видео в мониторе" value={selected?.key || ""} onChange={e => select(e.currentTarget.value)}>
          {!selected && <option value="">Выберите видео</option>}
          {!!results.length && <optgroup label="Версии монтажа">{results.map(s => <option key={s.key} value={s.key}>{s.title}</option>)}</optgroup>}
          {!!own.length && <optgroup label="Файлы карточки">{own.map(s => <option key={s.key} value={s.key}>{s.title}</option>)}</optgroup>}
          {!!refs.length && <optgroup label="Рилсы-прототипы">{refs.map(s => <option key={s.key} value={s.key}>{s.title}</option>)}</optgroup>}
        </select>
      </label>
      {listError && <p role="alert">{listError} <button type="button" onClick={() => setAttempt(n => n+1)}>Обновить референсы</button></p>}
      <div className={styles.switches} aria-label="Тип файла">
        <button type="button" aria-pressed={uploadRole === "footage"} onClick={() => setUploadRole("footage")}>Наша съёмка</button>
        <button type="button" aria-pressed={uploadRole === "reference"} onClick={() => setUploadRole("reference")}>Референс</button>
      </div>
      {(["footage", "reference"] as const).map(role => <div key={role} hidden={uploadRole !== role}>
        <AssetUpload role={role} cardId={card.id} csrf={csrf} assets={card.assets} onComplete={refresh} onExpired={onExpired} hideAssets onSelectFile={preview}
          onUploaded={(file,id) => setLocal(current => current?.file === file ? {...current, assetId:id} : current)}/>
      </div>)}
    </div>
  </details>;

  return <section id="edit" aria-label="Монтажная рилса" data-testid="reel-edit-desk" className={styles.desk}>
    <div className={styles.views} role="group" aria-label="Вид монтажной">
      <button type="button" aria-pressed={view === "both"} onClick={() => setView("both")}>Вместе</button>
      <button type="button" aria-pressed={view === "chat"} onClick={() => setView("chat")}>Чат</button>
      <button type="button" aria-pressed={view === "video"} onClick={() => setView("video")}>Видео</button>
    </div>
    <div className={styles.columns} data-view={view}>
      <div className={styles.left}>
        <ReferenceChat cardId={card.id} csrfToken={csrf} pendingSource={selected?.key === "local" && !local?.assetId}
          sourceContext={() => ({assetId:selected?.assetId, referenceId:selected?.referenceId, jobId:selected?.jobId,
            time:nativeUrl ? Math.round(playhead.current * 100) / 100 : undefined})}
          onUseReply={useReply} attachments={attachments}/>
      </div>
      <div className={styles.right}>
        <h3 className={styles.monitorTitle}><MonitorPlay size={16}/>{selected?.assetId || selected?.native?.startsWith("blob:") ? "Исходник" : selected?.referenceId ? "Референс" : "Результат монтажа"}</h3>
        <SourceMonitor key={selected?.native || selected?.embed || selected?.key || "empty"} source={selected} onTime={t => { playhead.current = t; }}/>
        {selected && <small className={styles.currentVersion}>{selected.title}</small>}
      </div>
    </div>
  </section>;
}
