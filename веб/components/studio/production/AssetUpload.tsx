"use client";

import Image from "next/image";
import { Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { fileSize, privateMediaUrl, productionRequest, ProductionError, errorText, type Role, type Asset, type Card } from "./client";
import { DriveVideoCover } from "./DriveVideoCover";
import styles from "./production.module.css";

const roleLabels: Record<Role, string> = { background: "Подготовленный PNG-фон", reference: "Референс", footage: "Оригинальная съёмка", music: "Музыка", voice: "Голосовая дорожка" };
type Upload = {id: string; offset: number; chunkSize: number; complete?: boolean};
type Props = {cardId: string; role: Role; csrf: string; assets: Asset[]; onComplete: () => Promise<void>; onExpired: () => void; hideAssets?: boolean; onSelectFile?: (file: File | null) => void; onUploaded?: (file: File, id: string) => void};

async function resumeKey(cardId: string, role: Role, file: File) {
  // Sample both ends to distinguish re-exports which retain the original filename and size.
  const fingerprint = new Blob([cardId, role, file.name, String(file.size), String(file.lastModified), file.slice(0, 65536), file.slice(-65536)]);
  const hash = await crypto.subtle.digest("SHA-256", await fingerprint.arrayBuffer());
  return "studio.resume." + Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}

function remember(key: string, id?: string) {
  try {
    if (id) window.localStorage.setItem(key, id);
    else window.localStorage.removeItem(key);
  } catch { /* Upload still works in memory when storage is disabled. */ }
}

export function AssetUpload({ cardId, role, csrf, assets, onComplete, onExpired, hideAssets, onSelectFile, onUploaded }: Props) {
  const [file, setFile] = useState<File | null>(null);
  const [comment, setComment] = useState("");
  const [driveLink, setDriveLink] = useState("");
  const driveRequest = useRef<{url:string; comment:string; rights:string; id:string} | null>(null);
  const [rights, setRights] = useState("");
  const [working, setWorking] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const controller = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const session = useRef<{key: string; id: string} | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; controller.current?.abort(); };
  }, []);

  const zip = file && (/\.zip$/i.test(file.name) || ["application/zip", "application/x-zip-compressed"].includes(file.type));
  const zipAllowed = role === "footage" || role === "reference";
  const [archiveProgress, setArchiveProgress] = useState("");

  async function upload() {
    if (!file || !file.size || controller.current || (role === "music" && !rights.trim())) return;
    const request = new AbortController();
    controller.current = request;
    const base = `/cards/${encodeURIComponent(cardId)}/uploads`;
    setWorking(true);
    setMessage("");
    try {
      const key = await resumeKey(cardId, role, file);
      const completedKeys: string[] = [];
      async function sendSource(
        source: {name: string; size: number; mime: string; role: Role}, uploadKey: string,
        stream: (offset: number, chunkSize: number, send: (chunk: Blob | Uint8Array<ArrayBuffer>, offset: number) => Promise<void>) => Promise<void>,
      ) {
        let saved = session.current?.key === uploadKey ? session.current.id : null;
        try { saved ||= window.localStorage.getItem(uploadKey); } catch { /* Optional persistence. */ }
        let state: Upload | undefined;
        if (saved) {
          try { state = await productionRequest<Upload>(`${base}/${encodeURIComponent(saved)}`, {signal: request.signal}); }
          catch (error) {
            if (!(error instanceof ProductionError) || error.status !== 404) throw error;
            remember(uploadKey);
          }
        }
        state ??= await productionRequest<Upload>(base, {method: "POST", signal: request.signal,
          body: JSON.stringify({...source, comment: comment.trim(), ...(source.role === "music" ? {rights: rights.trim()} : {})})}, csrf);
        const {id, chunkSize, offset} = state;
        if (!id || !Number.isSafeInteger(chunkSize) || chunkSize <= 0 || chunkSize > 8 * 1024 ** 2
            || !Number.isSafeInteger(offset) || offset < 0 || offset > source.size)
          throw new Error("Сервер не подтвердил параметры загрузки.");
        session.current = {key: uploadKey, id};
        remember(uploadKey, id);
        if (!zip) setProgress(offset);
        if (offset < source.size) {
          await stream(offset, chunkSize, async (chunk, position) => {
            const length = chunk instanceof Blob ? chunk.size : chunk.byteLength;
            const next = await productionRequest<Upload>(`${base}/${encodeURIComponent(id)}`, {
              method: "PATCH", signal: request.signal, headers: {"Upload-Offset": String(position), "Content-Type": "application/octet-stream"}, body: chunk,
            }, csrf);
            if (next.offset !== position + length)
              throw new Error("Сервер не подтвердил полученную часть файла. Возобновите загрузку.");
            if (zip) setArchiveProgress(`${source.name} · ${Math.round(next.offset / source.size * 100)}%`);
            else setProgress(next.offset);
          });
        }
        completedKeys.push(uploadKey);
        return id;
      }

      let id: string | undefined;
      let count = 0;
      if (zip) {
        if (!zipAllowed) throw new Error("Загружайте ZIP во вкладке «Наша съёмка» или «Референс».");
        setArchiveProgress("Читаем содержимое ZIP…");
        const {readSourceZip, transferZipSource} = await import("./source-zip");
        await readSourceZip(file, async sources => {
          for (const [index, source] of sources.entries()) {
            request.signal.throwIfAborted();
            setArchiveProgress(`Файл ${index + 1} из ${sources.length} · ${source.name}`);
            const sourceRole = role === "footage" && source.mime.startsWith("audio/") ? "voice" : role;
            await sendSource({name:source.name, size:source.size, mime:source.mime, role:sourceRole}, key + "." + index,
              (offset, chunkSize, send) => transferZipSource(source, offset, chunkSize, request.signal, send));
            count++;
          }
        });
      } else {
        const original = file;
        id = await sendSource({name:original.name, size:original.size, mime:original.type || "application/octet-stream", role},
          key, async (offset, chunkSize, send) => {
            for (let position = offset; position < original.size; position += chunkSize)
              await send(original.slice(position, position + chunkSize), position);
          });
      }
      await onComplete();
      if (!mounted.current) return;
      completedKeys.forEach(uploadKey => remember(uploadKey));
      if (id) onUploaded?.(file, id);
      session.current = null;
      setFile(null); setComment(""); setRights(""); setProgress(null);
      setMessage(zip ? `Исходники из ZIP загружены. Файлов: ${count}.` : "Файл сохранён в Студии");
      if (input.current) input.current.value = "";
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof ProductionError && error.status === 401) onExpired();
      else setMessage(request.signal.aborted ? "Загрузка приостановлена" : errorText(error));
      if (zip) await onComplete().catch(() => {});
    } finally {
      controller.current = null;
      if (mounted.current) {setWorking(false); setArchiveProgress("");}
    }
  }

  async function attachDrive() {
    const url = driveLink.trim();
    const text = comment.trim();
    if (!url || working || controller.current || (role === "music" && !rights.trim())) return;
    const request = new AbortController();
    controller.current = request;
    setWorking(true); setMessage("");
    if (driveRequest.current?.url !== url || driveRequest.current.comment !== text || driveRequest.current.rights !== rights.trim())
      driveRequest.current = {url,comment:text,rights:rights.trim(),id:crypto.randomUUID()};
    try {
      await productionRequest(`/cards/${encodeURIComponent(cardId)}/drive-assets`, {method:"POST",signal:request.signal,
        body:JSON.stringify({url,role,comment:text,...(role === "music" ? {rights:rights.trim()} : {}),requestId:driveRequest.current.id})},csrf);
      await onComplete();
      if (mounted.current) {
        setDriveLink(""); setComment(""); setRights("");
        driveRequest.current = null;
      }
    } catch (error) {
      if (mounted.current) {
        if (error instanceof ProductionError && error.status === 401) onExpired();
        else setMessage(errorText(error));
      }
    } finally { controller.current = null; if (mounted.current) setWorking(false); }
  }

  const linkInput = <div className={styles.actions}>
      <label>Ссылка на файл или папку Google Диска<input type="url" data-testid={`production-drive-url-${role}`} disabled={working}
        value={driveLink} onChange={e => setDriveLink(e.target.value)} placeholder="https://drive.google.com/file/d/…" /></label>
      <button type="button" data-testid={`production-drive-add-${role}`} disabled={working || !driveLink.trim() || (role === "music" && !rights.trim())} onClick={attachDrive}>Прикрепить исходники</button>
    </div>;

  return <div className={styles.upload}>
    <label className={onSelectFile ? styles.deskFile : undefined}>
      {onSelectFile ? <><Upload size={16} aria-hidden/><span>{file?.name || (role === "reference" ? "Выбрать файл референса" : "Выбрать исходник")}</span></> : roleLabels[role]}
      <input type="file" ref={input} data-testid={`production-upload-${role}`} disabled={working}
      accept={role === "background" ? "image/png,.png" : role === "voice" || role === "music" ? "audio/*,application/ogg,.wav,.m4a,.flac" : "video/*,audio/*,application/ogg,image/jpeg,image/png,image/webp,.mov,.mkv,.m4v,.wav,.zip,application/zip"}
      onChange={e => {
        const next = e.target.files?.[0] || null;
        setFile(next);
        onSelectFile?.(next && !/\.zip$/i.test(next.name) && !next.type.includes("zip") ? next : null);
        setMessage(""); setProgress(null);
      }} /></label>
    {role !== "background" && (onSelectFile ? <details><summary data-testid={`drive-once-${role}`}>Разовая ссылка</summary>{linkInput}</details> : linkInput)}
    {role === "footage" && driveLink.trim() && <small>Можно добавить видео, фотографии JPEG, PNG и WebP и аудио. После импорта аудио появится в разделе «Голос». Там можно назначить дорожку музыкой.</small>}
    {(file || driveLink.trim()) && role === "reference" && <label>Комментарий к референсу<input value={comment} onChange={e => setComment(e.target.value)} disabled={working || progress !== null} maxLength={2000}/></label>}
    {(file || driveLink.trim()) && role === "music" && <label>Права на музыку<input value={rights} onChange={e => setRights(e.target.value)} disabled={working || progress !== null} maxLength={2000} placeholder="Автор и лицензия или разрешение" required /></label>}
    {file && <>
      <div className={styles.actions}><button type="button" disabled={working || !file.size || (role === "music" && !rights.trim())} onClick={upload} data-testid={`production-send-${role}`}>{progress === null ? "Загрузить оригинал" : "Продолжить загрузку"}</button>
        {working && <button type="button" onClick={() => controller.current?.abort()}>Приостановить</button>}
        <span>{fileSize(file.size)}</span>
      </div>
      {progress !== null && <div><progress value={progress} max={file.size} aria-label="Загрузка файла" /> {Math.round(progress / file.size * 100)}%</div>}
      {!file.size && <p role="alert">Файл пуст.</p>}
    </>}
    <span role="status">{message || archiveProgress}</span>
    {!hideAssets && <AssetList assets={assets} role={role} cardId={cardId} csrf={csrf} onComplete={onComplete} onExpired={onExpired}/>}
  </div>;
}

type AudioRoleProps = Pick<Props,"cardId" | "csrf" | "onComplete" | "onExpired">;

function nextDriveCheck(epoch?: number) {
  return epoch && epoch * 1000 > Date.now() ? ` Следующая проверка в ${new Date(epoch * 1000).toLocaleTimeString("ru-RU", {hour:"2-digit",minute:"2-digit"})}.` : "";
}

export function DriveImports({card,role}: {card: Card; role?: Role}) {
  return <>
    {card.driveFolders?.filter(f => !role || f.role === role).map(f => <p key={f.id} role="status">{f.url && <a href={f.url} target="_blank" rel="noopener noreferrer" className="underline">Папка на Диске</a>} {f.message || "Импорт папки в очереди."}{nextDriveCheck(f.retryAfter)}</p>)}
    {card.uploads.filter(a => a.sourceDriveId && (!role || a.role === role)).map(a => <p key={a.id} role="status">{a.name} · {a.driveMessage || (
      ["verification_failed","failed","cancelled"].includes(a.driveStatus || "") ? "Не удалось импортировать файл. Проверьте ссылку и доступ." :
      a.driveStatus === "running" ? "Загружаем оригинал." : "Файл в очереди на загрузку.")}{nextDriveCheck(a.driveRetryAfter)}</p>)}
  </>;
}

function AudioRole({asset,cardId,csrf,onComplete,onExpired}: AudioRoleProps & {asset: Asset}) {
  const [role,setRole] = useState(asset.role === "music" ? "music" : "voice");
  const [rights,setRights] = useState(asset.rights || "");
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  async function save() {
    setBusy(true);
    setMessage("");
    try {
      await productionRequest(`/cards/${cardId}/assets/${asset.id}`,{method:"PATCH",body:JSON.stringify({role,rights:rights.trim()})},csrf);
      await onComplete();
    } catch (error) {
      if (error instanceof ProductionError && error.status === 401) onExpired();
      else setMessage(errorText(error));
    } finally { setBusy(false); }
  }
  return <div className={styles.actions}>
    <label>Назначение аудио<select value={role} disabled={busy} onChange={e => setRole(e.target.value)}>
      <option value="voice">Голос</option><option value="music">Музыка</option>
    </select></label>
    {role === "music" && <label>Права на музыку<input maxLength={2000} value={rights} disabled={busy} onChange={e => setRights(e.target.value)} required /></label>}
    {(role !== asset.role || (role === "music" && rights.trim() !== (asset.rights || ""))) &&
      <button type="button" disabled={busy || (role === "music" && !rights.trim())} onClick={save}>Сохранить назначение</button>}
    {message && <span role="alert">{message}</span>}
  </div>;
}

function AssetList({assets,role,...controls}: AudioRoleProps & {assets: Asset[]; role: Role}) {
  return <>{assets.filter(asset => asset.role === role).map(asset => {
      const url = privateMediaUrl(asset.url);
      const meta = asset.metadata;
      return <div className={styles.asset} key={asset.id}><strong>{asset.name}</strong>
        <small>{[fileSize(asset.size), meta?.width && meta.height && `${meta.width} × ${meta.height}`, meta?.fps && `${meta.fps} FPS`,
          meta?.duration && `${meta.duration.toFixed(1)} с`, meta?.videoCodec, meta?.audioCodec].filter(Boolean).join(" · ")}</small>
        {asset.mime.startsWith("audio/") && asset.role !== "reference" && <details><summary>Изменить назначение аудио</summary><AudioRole asset={asset} {...controls}/></details>}
        {asset.role === "music" && asset.rights && <p>Права на музыку · {asset.rights}</p>}
        {asset.comment && <p>{asset.comment}</p>}
        {asset.driveVideo && <DriveVideoCover href={asset.driveVideo.driveUrl} cover={asset.coverUrl} title={asset.name} testId={`production-drive-source-${asset.id}`}/>}
        {asset.driveStatus === "local_copy_changed" && <small role="alert">Локальная копия изменилась после проверки и оставлена для сверки.</small>}
        {asset.driveStatus && !asset.driveVideo && <small role="status">{asset.driveMessage || (asset.driveStatus === "failed" || asset.driveStatus === "verification_failed"
          ? "Не удалось подтвердить копию на Google Диске. Исходник сохранён." : "Ожидает сохранения на Google Диске")}{nextDriveCheck(asset.driveRetryAfter)}</small>}
        {!asset.driveVideo && url && (asset.mime.startsWith("video/") ? <video controls playsInline preload="metadata" src={url} aria-label={asset.name} /> :
          asset.mime.startsWith("audio/") ? <audio controls preload="metadata" src={url} aria-label={asset.name} /> :
            asset.mime.startsWith("image/") && meta?.width && meta.height ? <Image src={url} width={meta.width} height={meta.height} alt={asset.name} unoptimized /> : null)}
        <details><summary>Контрольная сумма SHA-256</summary><code>{asset.sha256}</code></details>
      </div>;
    })}
  </>;
}
