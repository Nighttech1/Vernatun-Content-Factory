"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Film, Paperclip } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { AssetUpload } from "../production/AssetUpload";
import { driveUrl, errorText, privateMediaUrl, productionRequest, type Card, type Job } from "../production/client";
import { ShootPlanEditor } from "./ShootPlanEditor";
import { ReferenceChat } from "./ReferenceChat";
import { embedUrl } from "./embed";
import { SourceMonitor, type MonitorSource } from "./SourceMonitor";
import styles from "./edit-desk.module.css";

type Props = {designPanel:ReactNode; card: Card; csrf: string; onExpired: () => void; refresh: () => Promise<void>; onBuild: (notes: string, baseJobId?:string) => Promise<boolean>; building:boolean; hasMaster:boolean; scriptApprovals:ReactNode; resultActions:(master:Job) => ReactNode};
type PrototypeChoice = {id: string; title: string; url: string};
type WorkingFile = {file: File; url: string; assetId?: string};
const outputLabels: Record<string,string> = {
  reel_rough_cut:"Черновой монтаж", reel_motion:"Версия с анимацией", reel_render:"Мастер", reel_revision:"Обновлённый мастер",
};
const outputDate = new Intl.DateTimeFormat("ru-RU",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit",timeZone:"Europe/Moscow"});

const phoneQuery = "(max-width: 767px)";
function subscribePhone(onChange: () => void) {
  const media = window.matchMedia(phoneQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}
const isPhone = () => window.matchMedia(phoneQuery).matches;
const serverIsPhone = () => false;

export function ReelEditDesk({designPanel, card, csrf, onExpired, refresh, onBuild, building, hasMaster, scriptApprovals, resultActions}: Props) {
  const [references, setReferences] = useState<PrototypeChoice[]>([]);
  const [listError, setListError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const search = useSearchParams();
  const openedForAnalysis = search.get("monitor") === "source";
  const [sourceKey, setSourceKey] = useState("");
  const [resultKey, setResultKey] = useState("");
  const [preferred, setPreferred] = useState<"source" | "result" | null>(openedForAnalysis ? "source" : null);
  const [documentTab, setDocumentTab] = useState<"script" | "design" | null>(search.get("monitor") === "script" ? "script" : null);
  const scriptOpen = documentTab === "script";
  const designOpen = documentTab === "design";
  const [latestReply, setLatestReply] = useState("");
  const onReplyReady = useCallback((id: string) => { setLatestReply(id); void refresh(); }, [refresh]);
  const [buildNotes, setBuildNotes] = useState("");
  const watchingSource = useRef(openedForAnalysis);
  const [uploadRole, setUploadRole] = useState<"footage" | "reference" | "voice" | "music">("footage");
  const [local, setLocal] = useState<WorkingFile | null>(null);
  const positions = useRef(new Map<string, number>());
  const phone = useSyncExternalStore(subscribePhone, isPhone, serverIsPhone);
  const [chatOpen, setChatOpen] = useState(!openedForAnalysis && search.get("monitor") !== "script");
  const showChatOnly = phone && chatOpen;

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
    const media = file && (/^(audio|video)\//.test(file.type) || /\.(mov|mp4|m4v|mkv|webm|wav|mp3|m4a|aac|flac|ogg|opus)$/i.test(file.name));
    setLocal(media ? {file, url:URL.createObjectURL(file)} : null);
    if (media) {
      setDocumentTab(null);
      setSourceKey("local");
      setPreferred("source");
      watchingSource.current = false;
    }
  }
  const own: MonitorSource[] = card.assets.flatMap(asset => {
    if (!/^(audio|video)\//.test(asset.mime) || (local?.assetId === asset.id)) return [];
    const original = driveUrl(asset.driveVideo?.driveUrl);
    const native = privateMediaUrl(asset.url);
    return [{key:asset.id, title:asset.name, audio:asset.mime.startsWith("audio/"), assetId:asset.id, native, original, embed:original ? embedUrl(original) || undefined : undefined}];
  });
  if (local) own.unshift({key:"local", title:local.file.name, audio:local.file.type.startsWith("audio/") || /\.(wav|mp3|m4a|aac|flac|ogg|opus)$/i.test(local.file.name), native:local.url, assetId:local.assetId});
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

  const inserts = card.assets.filter(asset => asset.insertMaterial && asset.mime.startsWith("video/"));
  const newestInsert = inserts.at(-1)?.id;
  const previousInsert = useRef(newestInsert);
  useEffect(() => {
    if (newestInsert && newestInsert !== previousInsert.current) {
      setSourceKey(newestInsert);
      setPreferred("source");
      watchingSource.current = true;
    }
    previousInsert.current = newestInsert;
  }, [newestInsert]);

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
    setChatOpen(false);
    setDocumentTab(null);
    watchingSource.current = value === "source";
    setPreferred(value);
  }
  function chooseMaterial(key: string) {
    const output = results.some(item => item.key === key);
    if (output) setResultKey(key);
    else setSourceKey(key);
    switchMonitor(output ? "result" : "source");
  }
  const selectedInsert = mode === "source" ? inserts.find(asset => asset.id === selected?.assetId)?.insertMaterial : undefined;
  const scriptStage = card.jobs.findLast(job => ["reel_storyboard", "reel_script"].includes(job.type) && job.status === "succeeded");
  const nativeUrl = selected?.native;
  const position = () => nativeUrl ? positions.current.get(nativeUrl) || 0 : undefined;

  const materialPicker = mode === "source" ? (own.length > 0 || refs.length > 0) && <label className={styles.picker}>Исходник в мониторе
    <select aria-label="Исходник в мониторе" value={source?.key || ""} onChange={e => chooseMaterial(e.currentTarget.value)}>
      {!source && <option value="">Выберите исходник</option>}
      {!!own.length && <optgroup label="Файлы карточки">{own.map(s => <option key={s.key} value={s.key}>{s.title}</option>)}</optgroup>}
      {!!refs.length && <optgroup label="Рилсы-прототипы">{refs.map(s => <option key={s.key} value={s.key}>{s.title}</option>)}</optgroup>}
    </select>
  </label> : results.length > 1 && <label className={styles.picker}>Версия монтажа
    <select value={result?.key || ""} onChange={e => chooseMaterial(e.currentTarget.value)}>
      {results.map(s => <option key={s.key} value={s.key}>{s.title}</option>)}
    </select>
  </label>;
  const attachments = <details className={styles.attach}>
    <summary data-testid="reel-edit-uploads"><Paperclip size={16}/> Добавить исходники</summary>
    <div className={styles.sources}>
      {listError && <p role="alert">{listError} <button type="button" onClick={() => setAttempt(n => n+1)}>Обновить референсы</button></p>}
      <div className={styles.switches} aria-label="Тип файла">
        <button type="button" aria-pressed={uploadRole === "footage"} onClick={() => setUploadRole("footage")}>Наша съёмка</button>
        <button type="button" aria-pressed={uploadRole === "reference"} onClick={() => setUploadRole("reference")}>Референс</button>
        <button type="button" aria-pressed={uploadRole === "voice"} onClick={() => setUploadRole("voice")}>Голос</button>
        <button type="button" aria-pressed={uploadRole === "music"} onClick={() => setUploadRole("music")}>Музыка</button>
      </div>
      {(["footage", "reference", "voice", "music"] as const).map(role => <div key={role} hidden={uploadRole !== role}>
        <AssetUpload role={role} cardId={card.id} csrf={csrf} assets={card.assets} onComplete={refresh} onExpired={onExpired} onSelectFile={preview}
          onUploaded={(file,id) => setLocal(current => current?.file === file ? {...current, assetId:id} : current)}/>
        {card.uploads.filter(item => item.sourceDriveId && item.role === role).map(item =>
          <small role="status" key={item.id}>{item.name} · {["failed","verification_failed","cancelled"].includes(item.driveStatus || "")
            ? "Не удалось импортировать. Проверьте подключение Google Диска и доступ к файлу." : "Ожидает проверки на Google Диске"}</small>)}
      </div>)}
    </div>
  </details>;

  return <section id="edit" aria-label="Монтажная рилса" data-testid="reel-edit-desk" className={styles.desk}>
    <div className={styles.columns} data-mobile-pane={chatOpen ? "chat" : "monitor"}>
      <div className={styles.modeSwitch} role="group" aria-label="Режим монитора">
        <button className={styles.chatTab} type="button" aria-pressed={showChatOnly} onClick={() => setChatOpen(true)}>Чат</button>
        <button type="button" aria-pressed={!showChatOnly && scriptOpen} onClick={() => {setChatOpen(false); setDocumentTab("script");}}>Сценарий</button>
        <button type="button" aria-pressed={!showChatOnly && !documentTab && mode === "source"} onClick={() => switchMonitor("source")}>Исходники</button>
        <button type="button" aria-pressed={!showChatOnly && designOpen} onClick={()=>{setChatOpen(false);setDocumentTab("design");}}>Дизайн</button>
        <button type="button" aria-pressed={!showChatOnly && !documentTab && mode === "result"} onClick={() => switchMonitor("result")}>Результат</button>
      </div>
      <div className={styles.left}>
        <ReferenceChat cardId={card.id} csrfToken={csrf} pendingSource={source?.key === "local" && !local?.assetId} suggestAnalysis={!!originating}
          sourceContext={() => ({assetId:source?.assetId, referenceId:source?.referenceId, jobId:result?.jobId, activeSource:mode,
            time:position()})}
          onReplyReady={onReplyReady}/>
      </div>
      <div className={styles.right}>
        <div hidden={Boolean(documentTab) || mode !== "source"}>{attachments}</div>
        <div hidden={!scriptOpen}><ShootPlanEditor cardId={card.id} csrf={csrf} visible={scriptOpen && !showChatOnly} revisionKey={latestReply + (scriptStage?.id || "")}/>{scriptOpen && scriptApprovals}</div>
        {designOpen && designPanel}
        <div className={styles.mediaPane} hidden={Boolean(documentTab)}>
        {mode === "source" && !!inserts.length && <section className={styles.inserts} aria-label="Вставки ИИ" data-testid="reel-inserts">
          <h3>Вставки ИИ</h3>
          <div>{inserts.map(asset => <button type="button" key={asset.id} data-testid={"reel-insert-" + asset.id}
            aria-pressed={source?.key === asset.id} onClick={() => chooseMaterial(asset.id)}>
            <Film size={15} aria-hidden/>{asset.name}
          </button>)}</div>
        </section>}
        {materialPicker}
        {!documentTab && !showChatOnly && <SourceMonitor key={mode + "-" + (selected?.native || selected?.embed || selected?.key || "empty")}
          source={selected} emptyLabel={mode === "result" ? "Готовой версии пока нет" : "Добавьте исходник или выберите референс в материалах"}
          initialTime={position() || 0}
          onTime={t => { if (nativeUrl) positions.current.set(nativeUrl, Math.round(t * 100) / 100); }}/>}
        {selected && <small className={styles.currentVersion}>{selected.title}</small>}
        {selectedInsert && <small className={styles.credit}>
          {selectedInsert.sourceUrl?.startsWith("https://") ? <a href={selectedInsert.sourceUrl} target="_blank" rel="noreferrer">{selectedInsert.provider}</a> : selectedInsert.provider}
          {" · "}{selectedInsert.license}
        </small>}
        {mode === "result" && scriptApprovals && <button type="button" onClick={() => setDocumentTab("script")}>Перейти к согласованию сценария</button>}
        {mode === "result" && selectedMaster && resultActions(selectedMaster)}
        {mode === "result" && <form className={styles.build} onSubmit={async e => {
          e.preventDefault(); if (!building && await onBuild(buildNotes,selectedMaster?.id)) setBuildNotes("");
        }}>
          <label>Замечания к монтажу<textarea rows={3} value={buildNotes} maxLength={12000} onChange={e => setBuildNotes(e.target.value)} placeholder="Укажите таймкод и что изменить"/></label>
          <button type="submit" disabled={building}>{building ? "Задание в работе" : hasMaster ? (buildNotes.trim() ? "Пересобрать по замечаниям" : "Пересобрать с текущим дизайном") : "Собрать рилс"}</button>
        </form>}
        </div>
        {!documentTab && mode === "source" && card.driveFolders?.map(folder => <small key={folder.id} role="status">{folder.message || ("Импорт папки · " + folder.status)}{typeof folder.count === "number" && (" · Файлов: " + folder.count)}</small>)}
      </div>
    </div>
  </section>;
}
