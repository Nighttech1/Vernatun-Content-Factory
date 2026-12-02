"use client";

import { useEffect, useRef, useState } from "react";
import { Clapperboard, MonitorPlay, Paperclip } from "lucide-react";
import { AssetUpload } from "../production/AssetUpload";
import { driveUrl, errorText, privateMediaUrl, productionRequest, type Card } from "../production/client";
import { ReferenceChat } from "./ReferenceChat";
import { embedUrl } from "./embed";
import { SourceMonitor, type MonitorSource } from "./SourceMonitor";
import styles from "./edit-desk.module.css";

type Props = {card: Card; csrf: string; onExpired: () => void; refresh: () => Promise<void>; useReply: (text: string) => void};
type PrototypeChoice = {id: string; title: string; url: string};
type WorkingFile = {file: File; url: string; assetId?: string};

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
  const refs: MonitorSource[] = references.map(r => ({key:"ref-"+r.id, title:r.title, referenceId:r.id, original:r.url, embed:embedUrl(r.url) || undefined}));
  const originating = refs.find(r => card.id === "prototype-" + r.referenceId);
  const selected = [...own, ...refs].find(s => s.key === selectedKey) || own[0] || originating;
  // A changed source has a new time origin even before metadata or a timeupdate arrives.
  const nativeUrl = selected?.native;
  useEffect(() => { playhead.current = 0; }, [selected?.key, nativeUrl]);

  return <section id="edit" aria-label="Монтажная рилса" data-testid="reel-edit-desk" className={styles.desk}>
    <header className={styles.title}><Clapperboard size={23}/><h3>Монтажная</h3></header>
    <div className={styles.views} role="group" aria-label="Вид монтажной">
      <button type="button" aria-pressed={view === "both"} onClick={() => setView("both")}>Вместе</button>
      <button type="button" aria-pressed={view === "chat"} onClick={() => setView("chat")}>Чат</button>
      <button type="button" aria-pressed={view === "video"} onClick={() => setView("video")}>Видео</button>
    </div>
    <div className={styles.columns} data-view={view}>
      <div className={styles.left}>
        <ReferenceChat cardId={card.id} csrfToken={csrf} pendingSource={selected?.key === "local" && !local?.assetId}
          sourceContext={() => ({assetId:selected?.assetId, referenceId:selected?.referenceId, time:nativeUrl ? Math.round(playhead.current * 100) / 100 : undefined})}
          onUseReply={useReply}/>
        <div className={styles.sources}><h4><Paperclip size={16}/> Загрузка исходников</h4>
          <div className={styles.switches} aria-label="Тип файла">
            <button type="button" aria-pressed={uploadRole === "footage"} onClick={() => setUploadRole("footage")}>Наша съёмка</button>
            <button type="button" aria-pressed={uploadRole === "reference"} onClick={() => setUploadRole("reference")}>Референс</button>
          </div>
          {(["footage", "reference"] as const).map(role => <div key={role} hidden={uploadRole !== role}>
            <AssetUpload role={role} cardId={card.id} csrf={csrf} assets={card.assets} onComplete={refresh} onExpired={onExpired} hideAssets onSelectFile={preview}
              onUploaded={(file,id) => setLocal(current => current?.file === file ? {...current, assetId:id} : current)}/>
          </div>)}
        </div>
      </div>
      <div className={styles.right}>
        <label className={styles.pick}><span><MonitorPlay size={17}/> Видео в мониторе</span><select aria-label="Видео в мониторе" value={selected?.key || ""} onChange={e => select(e.currentTarget.value)}>
          {!selected && <option value="">Выберите видео</option>}
          {!!own.length && <optgroup label="Файлы карточки">{own.map(s => <option key={s.key} value={s.key}>{s.title}</option>)}</optgroup>}
          {!!refs.length && <optgroup label="Рилсы-прототипы">{refs.map(s => <option key={s.key} value={s.key}>{s.title}</option>)}</optgroup>}
        </select></label>
        {listError && <p role="alert">{listError} <button type="button" onClick={() => setAttempt(n => n+1)}>Обновить референсы</button></p>}
        <SourceMonitor key={selected?.native || selected?.embed || selected?.key || "empty"} source={selected} onTime={t => { playhead.current = t; }}/>
      </div>
    </div>
  </section>;
}

export function EmptyEditDesk() {
  return <section className={styles.desk} aria-label="Монтажная рилса" data-testid="reel-edit-desk">
    <header className={styles.title}><Clapperboard size={23}/><h3>Монтажная</h3></header>
    <div className={styles.columns}>
      <div className={styles.emptyIntro}><h4>Первый монтаж</h4><p>Создайте карточку, чтобы загрузить съёмку, выбрать референс и обсудить правки с ИИ.</p>
        <button type="button" onClick={() => document.getElementById("production-create-entry")?.focus()}>Назвать рилс</button></div>
      <SourceMonitor onTime={() => {}}/>
    </div>
  </section>;
}
