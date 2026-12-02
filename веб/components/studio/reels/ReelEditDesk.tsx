"use client";

import { useEffect, useRef, useState } from "react";
import { Paperclip } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { AssetUpload } from "../production/AssetUpload";
import { driveUrl, errorText, privateMediaUrl, productionRequest, type Card } from "../production/client";
import { ShootPlanEditor, type PlanProposal } from "./ShootPlanEditor";
import { ReferenceChat } from "./ReferenceChat";
import { embedUrl } from "./embed";
import { SourceMonitor, type MonitorSource } from "./SourceMonitor";
import styles from "./edit-desk.module.css";

type Props = {card: Card; csrf: string; onExpired: () => void; refresh: () => Promise<void>; onBuild: (notes: string, baseJobId?:string) => Promise<boolean>; building:boolean; hasMaster:boolean};
type PrototypeChoice = {id: string; title: string; url: string};
type WorkingFile = {file: File; url: string; assetId?: string};
const outputLabels: Record<string,string> = {
  reel_rough_cut:"Черновой монтаж", reel_motion:"Версия с анимацией", reel_render:"Мастер", reel_revision:"Обновлённый мастер",
};
const outputDate = new Intl.DateTimeFormat("ru-RU",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit",timeZone:"Europe/Moscow"});

export function ReelEditDesk({card, csrf, onExpired, refresh, onBuild, building, hasMaster}: Props) {
  const [references, setReferences] = useState<PrototypeChoice[]>([]);
  const [listError, setListError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const search = useSearchParams();
  const openedForAnalysis = search.get("monitor") === "source";
  const [sourceKey, setSourceKey] = useState("");
  const [resultKey, setResultKey] = useState("");
  const [preferred, setPreferred] = useState<"source" | "result" | null>(openedForAnalysis ? "source" : null);
  const [scriptOpen, setScriptOpen] = useState(false);
  const [proposal, setProposal] = useState<PlanProposal | null>(null);
  const [buildNotes, setBuildNotes] = useState("");
  const notesInput = useRef<HTMLTextAreaElement>(null);
  const watchingSource = useRef(openedForAnalysis);
  const [uploadRole, setUploadRole] = useState<"footage" | "reference">("footage");
  const [local, setLocal] = useState<WorkingFile | null>(null);
  const positions = useRef(new Map<string, number>());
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
    if (video) {
      setScriptOpen(false);
      setSourceKey("local");
      setPreferred("source");
      watchingSource.current = false;
    }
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
    if (newest && newest !== previousOutput.current) {
      setResultKey(newest);
      if (!watchingSource.current) setPreferred("result");
    }
    previousOutput.current = newest;
  }, [newest]);

  const library = card.prototype
    ? [card.prototype, ...references.filter(r => r.id !== card.prototype?.id)]
    : references;
  const refs: MonitorSource[] = library.map(r => ({
    key:"ref-"+r.id, title:r.title, referenceId:r.id, original:r.url, embed:embedUrl(r.url) || undefined,
  }));
  const originating = refs.find(r => r.referenceId === card.prototype?.id || card.id === "prototype-" + r.referenceId);
  const source = [...own, ...refs].find(s => s.key === sourceKey) || originating || own[0];
  const result = results.find(s => s.key === resultKey) || results[0];
  const selectedMaster = card.jobs.find(j => j.id === result?.jobId && ["reel_render","reel_revision"].includes(j.type));
  const mode = preferred || (result ? "result" : "source");
  const selected = mode === "source" ? source : result;

  function switchMonitor(value: "source" | "result") {
    setScriptOpen(false);
    watchingSource.current = value === "source";
    setPreferred(value);
  }
  function chooseMaterial(key: string) {
    const output = results.some(item => item.key === key);
    if (output) setResultKey(key);
    else setSourceKey(key);
    switchMonitor(output ? "result" : "source");
  }
  const nativeUrl = selected?.native;
  const position = () => nativeUrl ? positions.current.get(nativeUrl) || 0 : undefined;

  const attachments = <details className={styles.attach}>
    <summary data-testid="reel-edit-uploads"><Paperclip size={16}/> Добавить исходники</summary>
    <div className={styles.sources}>
      <label>Видео в мониторе
        <select aria-label="Видео в мониторе" value={selected?.key || ""} onChange={e => chooseMaterial(e.currentTarget.value)}>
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
        <ReferenceChat cardId={card.id} csrfToken={csrf} pendingSource={source?.key === "local" && !local?.assetId} suggestAnalysis={!!originating}
          sourceContext={() => ({assetId:source?.assetId, referenceId:source?.referenceId, jobId:result?.jobId, activeSource:mode,
            time:position()})}
          onUseReply={text => {setBuildNotes(text); switchMonitor("result"); setView("video"); requestAnimationFrame(() => notesInput.current?.focus());}}
          onPlan={plan => {setProposal(plan); setScriptOpen(true); setView("video");}}/>
      </div>
      <div className={styles.right}>
        <div className={styles.modeSwitch} role="group" aria-label="Режим монитора">
          <button type="button" aria-pressed={scriptOpen} onClick={() => setScriptOpen(true)}>Сценарий</button>
          <button type="button" aria-pressed={!scriptOpen && mode === "source"} onClick={() => switchMonitor("source")}>Исходник</button>
          <button type="button" aria-pressed={!scriptOpen && mode === "result"} onClick={() => switchMonitor("result")}>Результат</button>
        </div>
        {attachments}
        <div hidden={!scriptOpen}><ShootPlanEditor cardId={card.id} csrf={csrf} visible={scriptOpen} hasGenerated={card.jobs.some(j => ["reel_storyboard","reel_script"].includes(j.type) && j.status === "succeeded")} proposal={proposal} onApplied={() => setProposal(null)}/></div>
        <div className={styles.mediaPane} hidden={scriptOpen}>
        <SourceMonitor key={mode + "-" + (selected?.native || selected?.embed || selected?.key || "empty")}
          source={selected} emptyLabel={mode === "result" ? "Готовой версии пока нет" : "Добавьте исходник или выберите референс в материалах"}
          initialTime={position() || 0}
          onTime={t => { if (nativeUrl) positions.current.set(nativeUrl, Math.round(t * 100) / 100); }}/>
        {selected && <small className={styles.currentVersion}>{selected.title}</small>}
        {mode === "result" && <form className={styles.build} onSubmit={async e => {
          e.preventDefault(); if (!building && (!hasMaster || buildNotes.trim()) && await onBuild(buildNotes,selectedMaster?.id)) setBuildNotes("");
        }}>
          <label>Замечания к монтажу<textarea ref={notesInput} rows={3} value={buildNotes} maxLength={12000} onChange={e => setBuildNotes(e.target.value)} placeholder="Укажите таймкод и что изменить"/></label>
          <button type="submit" disabled={building || (hasMaster && !buildNotes.trim())}>{building ? "Задание в работе" : hasMaster ? "Пересобрать по замечаниям" : "Собрать рилс"}</button>
        </form>}
        </div>
        {card.driveFolders?.map(folder => <small key={folder.id} role="status">{folder.message || ("Импорт папки · " + folder.status)}{typeof folder.count === "number" && (" · Видео: " + folder.count)}</small>)}
      </div>
    </div>
  </section>;
}
