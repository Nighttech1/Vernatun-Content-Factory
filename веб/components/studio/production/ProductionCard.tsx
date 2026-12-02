"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Pencil } from "lucide-react";
import { ReelEditDesk } from "../reels/ReelEditDesk";
import { AssetList, AssetUpload } from "./AssetUpload";
import { DriveVideoCover } from "./DriveVideoCover";
import { CardBrief } from "./CardBrief";
import { MasterInspection } from "./MasterInspection";
import { fieldsOf, JobResult } from "./JobResult";
import { activeJob, driveUrl, errorText, privateMediaUrl, ProductionError, productionRequest, statusLabel, type Card, type Format, type Job, type Role, type Stage } from "./client";
import styles from "./production.module.css";

const jobButtons: Record<string, string> = {
  reel_reference_analysis: "Разобрать референс", reel_meme_search: "Найти вставки",
  reel_script: "Подготовить сценарий", reel_storyboard: "Создать раскадровку",
  reel_transcription: "Распознать речь", reel_rough_cut: "Запустить монтаж",
  reel_motion: "Добавить анимацию", reel_render: "Собрать мастер", reel_art_review: "Передать на проверку",
  reel_revision: "Отправить замечания", reel_delivery: "Передать утверждённый ролик",
};
const displayDate = new Intl.DateTimeFormat("ru-RU", {day:"numeric", month:"short", year:"numeric", hour:"2-digit", minute:"2-digit"});

function when(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : displayDate.format(date);
}

function Section({name, children, id}: {name: string; children: ReactNode; id: string}) {
  return <section id={id} data-testid={`production-section-${id}`} className={styles.section} aria-label={name}><h3>{name}</h3>{children}</section>;
}

const stageLabels: Record<string, string> = {production:"Подготовка", render:"Рендер", technical_review:"Техническая проверка", validation:"Проверка результата", isolation:"Подготовка рабочей папки"};
function JobState({job}: {job: Job}) {
  return <div className={styles.jobState}><span className={styles.status} data-state={job.status}>{statusLabel[job.status] || job.status}</span>
    {job.stage && job.stage !== job.type && <small>{stageLabels[job.stage] || jobButtons[job.stage] || job.stage}</small>}
    {activeJob(job) && Number.isFinite(job.progress) && <><progress aria-label="Прогресс задания" max={100} value={job.progress}/><small>{Math.round(job.progress || 0)}%</small></>}
    {job.message && <span>{job.message}</span>}
  </div>;
}

type Props = {id: string; format: Format; csrf: string; onExpired: () => void};
export function ProductionCard({id, format, csrf, onExpired}: Props) {
  const [card, setCard] = useState<Card | null>(null);
  const [notes, setNotes] = useState("");
  const [rename, setRename] = useState<string | null>(null);
  const renameButton = useRef<HTMLButtonElement>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [readError, setReadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [version, setVersion] = useState("");
  const [playbackAttestation, setPlaybackAttestation] = useState({id: "", art: false, editor: false});
  const [scriptNotes, setScriptNotes] = useState("");
  const sequence = useRef(0);
  const alive = useRef(true);
  const lock = useRef(false);
  const mutationIds = useRef(new Map<string,string>());
  const reduceMotion = useReducedMotion();
  const base = `/cards/${encodeURIComponent(id)}`;

  const reportError = useCallback((err: unknown, write: boolean) => {
    if (!alive.current) return;
    if (err instanceof ProductionError && err.status === 401) onExpired();
    else (write ? setActionError : setReadError)(errorText(err));
  }, [onExpired]);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const seq = ++sequence.current;
    try {
      const next = await productionRequest<Card>(base, {signal});
      if (next.format !== format.id) throw new Error("Эта карточка относится к другому модулю.");
      if (alive.current && sequence.current === seq && !signal?.aborted) {setCard(next); setReadError("");}
    } catch (err) {
      if (!signal?.aborted && sequence.current === seq) reportError(err, false);
    }
  }, [base, format.id, reportError]);

  useEffect(() => {
    const controller = new AbortController();
    alive.current = true;
    let timer: ReturnType<typeof setTimeout>;
    let generation = 0;
    async function poll() {
      const active = ++generation;
      clearTimeout(timer);
      if (document.hidden) return;
      await refresh(controller.signal);
      if (!controller.signal.aborted && generation === active) timer = setTimeout(poll, 6000);
    }
    void poll();
    document.addEventListener("visibilitychange", poll);
    return () => {
      alive.current = false; controller.abort(); clearTimeout(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [refresh]);

  async function write(path: string, payload: object, method: "POST" | "PATCH" = "POST") {
    if (lock.current) return false;
    lock.current = true; setBusy(true); setActionError(""); setNotice("");
    const key = path + JSON.stringify(payload);
    try {
      let body = payload;
      if (method === "POST") {
        const requestId = mutationIds.current.get(key) || crypto.randomUUID();
        mutationIds.current.set(key, requestId);
        body = {...payload, requestId};
      }
      await productionRequest(base + path, {method, body: JSON.stringify(body)}, csrf);
      mutationIds.current.delete(key);
      await refresh();
      return true;
    } catch (err) {
      if (err instanceof ProductionError && err.status < 500) mutationIds.current.delete(key);
      reportError(err, true);
      return false;
    } finally {lock.current = false; if (alive.current) setBusy(false);}
  }

  async function start(type: string, instructions = notes) {
    if (await write("/jobs", {type, notes: instructions.trim()}) && alive.current) setNotice("Задание добавлено в очередь");
  }
  async function act(job: Job, action: "cancel" | "retry" | "approveScript" | "approveFinal") {
    const ok = await write(`/jobs/${encodeURIComponent(job.id)}`, {action, notes: notes.trim()});
    if (ok && alive.current) setNotice(action.startsWith("approve") ? "Согласование сохранено" : action === "cancel" ? "Запрошена остановка" : "Повторное задание добавлено в очередь");
  }

  const retryRead = <button type="button" onClick={() => refresh()}>Повторить загрузку</button>;
  if (!card) return <div role="status">{readError ? <>{readError} {retryRead}</> : "Открываем карточку…"}</div>;
  const jobs = [...card.jobs].sort((a,b) => b.createdAt.localeCompare(a.createdAt));
  const stages = new Map(format.stages.map(stage => [stage.id, stage]));
  const latest = (type: string) => jobs.find(job => job.type === type);
  const done = (type: string) => jobs.find(job => job.type === type && job.status === "succeeded");
  const uploads = (role: Role) => <AssetUpload cardId={id} csrf={csrf} role={role} assets={card.assets} onComplete={refresh} onExpired={onExpired}/>;
  const approved = (job: Job) => ("approved" in job && job.approved === true) || job.id === card.approvedScriptJobId || job.id === card.approvedFinalJobId;
  const isReel = format.id === "custom-reels";
  const isGraphics = format.acceptsBackground === true;
  const isArticle = format.id === "site-articles" || format.id === "tg-articles";
  const versionJobs = jobs.filter(job => job.status === "succeeded" && (driveUrl(job.driveVideo?.driveUrl) || privateMediaUrl(job.playbackUrl)) && (job.type === "reel_render" || job.type === "reel_revision"));
  const released = jobs.find(job => job.id === card.approvedFinalJobId);
  const releasedHash = fieldsOf(released).masterSha256;
  const defaultMaster = versionJobs.find(job => releasedHash && fieldsOf(job).masterSha256 === releasedHash);
  const master = versionJobs.find(job => job.id === version) || defaultMaster || versionJobs[0];
  const sha = fieldsOf(master).masterSha256;
  const acceptedReview = typeof sha === "string" && master ? jobs.find(job => job.type === "reel_art_review" &&
    job.status === "succeeded" && fieldsOf(job).renderJobId === master.id && fieldsOf(job).masterSha256 === sha) : undefined;
  const reviewFields = fieldsOf(acceptedReview);
  const noFindings = Array.isArray(reviewFields.findings) && reviewFields.findings.length === 0;
  const canConfirm = reviewFields.requiresPlayback === true && noFindings &&
    reviewFields.modelArtVerdict === "ACCEPT" && reviewFields.modelEditorVerdict === "ACCEPT";
  const playbackConfirmed = acceptedReview && "playbackConfirmed" in acceptedReview && acceptedReview.playbackConfirmed === true;
  const isCurrent = master?.id === versionJobs[0]?.id && acceptedReview?.id === latest("reel_art_review")?.id;
  const passed = noFindings && (reviewFields.requiresPlayback === true ? !!playbackConfirmed :
    reviewFields.artVerdict === "ACCEPT" && reviewFields.editorVerdict === "ACCEPT");
  const finalApproved = !!acceptedReview && acceptedReview.id === card.approvedFinalJobId;
  const delivery = fieldsOf(typeof sha === "string" ? jobs.find(job => job.type === "reel_delivery" &&
    job.status === "succeeded" && fieldsOf(job).masterSha256 === sha) : undefined);
  const receipt = delivery.delivery && typeof delivery.delivery === "object" && !Array.isArray(delivery.delivery) ? delivery.delivery as Record<string,unknown> : undefined;
  const cloud = receipt?.downloadVerified === true && receipt.sha256 === sha && receipt.cardId === card.id && receipt.versionId === master?.id ? driveUrl(receipt.driveUrl) : undefined;
  const driveMaster = (finalApproved && cloud) || driveUrl(master?.driveVideo?.driveUrl);
  const imports = card.uploads.filter(u => u.sourceDriveId);
  const partialUploads = card.uploads.filter(u => !u.complete && !u.sourceDriveId);
  const showImports = (role: Role) => imports.filter(item => item.role === role).map(item => <p role="status" key={item.id}>{item.driveStatus === "verification_failed" || item.driveStatus === "failed"
        ? "Не удалось получить видео с Google Диска. Проверьте ссылку и доступ к файлу." : "Проверяем видео с Google Диска…"} · {item.sourceDriveId}</p>);
  const reviewAttestation = playbackAttestation.id === acceptedReview?.id ? playbackAttestation : {art: false, editor: false};
  const script = done("reel_script");
  const caption = delivery.caption || fieldsOf(jobs.find(job => job.id === card.approvedScriptJobId)).caption;
  const anyActive = jobs.some(job => job.type !== "full" && activeJob(job));
  const currentFull = jobs.find(job => job.type === "full" && (activeJob(job) || job.status === "waiting_approval"));
  const hasFull = !!currentFull;
  const waitingForReview = currentFull?.status === "waiting_approval" && currentFull.stage === "reel_art_review";

  function stageView(stage: Stage, showResult = true) {
    const job = latest(stage.id);
    const result = done(stage.id);
    const isReview = stage.id.includes("review");
    const isRevision = stage.id === "reel_revision";
    const unmet = stage.requires.filter(id => {
      const prior = latest(id);
      return !prior || prior.status !== "succeeded" || (stages.get(id)?.approval && !approved(prior));
    });
    const planningOnly = stage.availability === "planning-only";
    const unmetLabels = unmet.map(id => stages.get(id)?.label || id);
    const canApprove = !!stage.approval && result?.id === job?.id && !!result && !approved(result);
    return <div key={stage.id} className={styles.stage}>
      <div className={styles.actions}>
        <button type="button" data-testid={`production-job-${stage.id}`} aria-describedby={planningOnly ? `reason-${stage.id}` : undefined} disabled={planningOnly || busy || anyActive || unmet.length > 0 || (isRevision && !notes.trim())}
          onClick={() => start(stage.id)}>{jobButtons[stage.id] || stage.label}</button>
        {job && <JobState job={job}/>}
        {job && (activeJob(job) || job.status === "waiting_approval") && <button disabled={busy} onClick={() => act(job,"cancel")}>Остановить</button>}
        {job && ["failed","cancelled","waiting_material"].includes(job.status) && <button disabled={busy} onClick={() => act(job,"retry")}>Повторить</button>}
        {result && approved(result) && <span className={styles.accepted}>Согласовано владельцем</span>}
        {canApprove && !isReview && <button disabled={busy} data-testid={stage.id === "reel_script" ? "production-approve-script" : `production-approve-${stage.id}`} onClick={() => act(result,"approveScript")}>Согласовать {stage.id === "reel_script" ? "сценарий" : "этап"}</button>}
        {canApprove && isReview && !isReel && <button disabled={busy} onClick={() => act(result,"approveFinal")}>Утвердить версию</button>}
      </div>
      {planningOnly ? <small id={`reason-${stage.id}`}>{stage.availabilityNote || "Монтажный движок для этого этапа ещё не подключён."}</small> : stage.engine && <small>{stage.engine}</small>}
      {!planningOnly && unmet.length > 0 && <small>Сначала завершите этапы: {unmetLabels.join(", ")}.</small>}
      {result && showResult && <JobResult job={result} stage={stage}/>}
    </div>;
  }
  const show = (id: string) => {const stage = stages.get(id); return stage && stageView(stage);};
  const targets = isReel ? [["edit","Монтажная"],["references","Референсы"],["analysis","Анализ"],["script","Сценарий"],["sources","Исходники"],["assembly","Сборка"],["final","Готовый ролик"]] : [["references","Задание"],...(!isArticle ? [["sources","Материалы"]] : []),["stages","Этапы"]];
  return <motion.article className={styles.card} initial={reduceMotion ? false : {y: 4}} animate={{y: 0}} transition={{duration: reduceMotion ? 0 : .18}}>
    {isReel && rename !== null ? <form className={styles.titleForm} onSubmit={async event => {
      event.preventDefault();
      if (!rename.trim() || busy) return;
      if (rename.trim() === card.title || await write("", {title:rename.trim()}, "PATCH")) {
        setRename(null);
        requestAnimationFrame(() => renameButton.current?.focus());
      }
    }}>
      <label>Название рилса<input type="text" autoFocus required maxLength={200} data-testid="reel-title-input"
        disabled={busy} value={rename} onChange={e => setRename(e.currentTarget.value)}/></label>
      <button type="submit" data-testid="reel-save-title" disabled={busy || !rename.trim()}>Сохранить</button>
      <button type="button" disabled={busy} onClick={() => {
        setRename(null); requestAnimationFrame(() => renameButton.current?.focus());
      }}>Отмена</button>
    </form> : <div className={styles.titleRow}>
      <h2 className={styles.cardTitle}>{card.title}</h2>
      {isReel && <button type="button" data-testid="reel-rename" ref={renameButton} aria-label="Изменить название рилса"
        onClick={() => setRename(card.title)}><Pencil size={16} aria-hidden/></button>}
    </div>}
    {readError && <p className={styles.error} role="alert">{readError} {retryRead}</p>}
    {actionError && <p className={styles.error} role="alert">{actionError}</p>}
    <span role="status" className={styles.notice}>{notice}</span>
    {isReel && <button type="button" className={styles.toolsToggle} data-testid="reel-production-tools" aria-expanded={toolsOpen} onClick={() => setToolsOpen(v => !v)}>Управление производством</button>}
    {(!isReel || toolsOpen) && <div className={styles.tools}>
    <nav className={styles.navigation} aria-label="Разделы карточки">{targets.map(([anchor,label]) => <a href={`#${anchor}`} key={anchor}>{label}</a>)}<a href="#history">История</a></nav>
    <Section id="references" name={isReel ? "Референсы" : "Творческое задание"}>
      <CardBrief tags={isReel ? card.tags || [] : undefined} brief={card.brief} links={card.links} busy={busy} onSave={patch => write("",patch,"PATCH")} />
      {isReel ? <AssetList role="reference" assets={card.assets}/> : uploads("reference")}
      {showImports("reference")}
      {isReel && stages.has("reel_reference_analysis") && stageView(stages.get("reel_reference_analysis")!, false)}
    </Section>
    {isReel && <>
      <Section id="analysis" name="Анализ">
        {done("reel_reference_analysis") && stages.has("reel_reference_analysis") ?
          <JobResult job={done("reel_reference_analysis")!} stage={stages.get("reel_reference_analysis")!}/> :
          <p>Добавьте референс и запустите его разбор. Если площадка ограничивает доступ по ссылке, загрузите файл.</p>}
        {show("reel_meme_search")}
      </Section>
      <Section id="script" name="Сценарий">
        {show("reel_script")}{show("reel_storyboard")}
        {script && <div className={styles.brief}><label>Замечания к сценарию<textarea value={scriptNotes} onChange={e => setScriptNotes(e.target.value)} rows={2} maxLength={12000}/></label>
          <button type="button" disabled={busy || anyActive || !scriptNotes.trim()} onClick={() => start("reel_script", scriptNotes)}>Вернуть сценарий на доработку</button>
        </div>}
      </Section>
    </>}
    {!isArticle && <Section id="sources" name={isReel ? "Исходники" : "Материалы"}>
      <p>После паузы или перезагрузки выберите тот же файл, чтобы продолжить с сохранённого места.</p>
      {showImports("footage")}
      {partialUploads.length > 0 && <details><summary>Незавершённые загрузки</summary><ul>{partialUploads.map(u => <li key={u.id}>{u.name} · {Math.floor(100*u.offset/u.size)}%</li>)}</ul></details>}
      {isGraphics ? <><p>{format.id === "carousel-engine" ? "Загрузите семь принятых PNG-фонов по порядку слайдов. Перед следующим файлом дождитесь сохранения предыдущего." : "Загрузите подготовленный PNG с утверждённым текстом для фирменной сборки."}</p>{uploads("background")}</> :
        <div className={styles.sourceGrid}>{isReel ? <AssetList role="footage" assets={card.assets}/> : uploads("footage")}{uploads("voice")}{uploads("music")}</div>}
    </Section>}
    <Section id={isReel ? "assembly" : "stages"} name={isReel ? "Монтаж" : "Этапы производства"}>
      <label>Пожелания и замечания владельца<textarea id={isReel ? "reel-assembly-notes" : undefined} rows={3} value={notes} maxLength={12000} onChange={e => setNotes(e.target.value)} placeholder="Что изменить? Для правки укажите таймкод и желаемый результат."/></label>
      {format.fullMode && <div className={styles.actions}><button className={styles.primary} data-testid="production-job-full" disabled={busy || hasFull || anyActive} onClick={() => start("full")}>Полное производство</button>
        {latest("full") && <JobState job={latest("full")!}/>}
        {hasFull && <button disabled={busy} onClick={() => act(latest("full")!, "cancel")}>Остановить производство</button>}
      </div>}
      {isReel ? ["reel_transcription","reel_rough_cut","reel_motion","reel_render","reel_art_review","reel_revision"].map(type => show(type)) : format.stages.map(stage => stageView(stage))}
    </Section>
    {isReel && <Section id="final" name="Готовый ролик">
      {!master && <p>Мастер появится здесь после успешного рендера.</p>}
      {master && <>
        <label>Версия мастера<select value={master.id} onChange={e => setVersion(e.target.value)}>{versionJobs.map(job =>
          <option key={job.id} value={job.id}>{when(job.createdAt)} · {job.id.slice(0,8)}</option>)}</select></label>
        <p className={styles.status}>{finalApproved ? "Утверждён владельцем" : passed ? "Готов к согласованию" : "Рабочая версия · ожидает приёмку"}</p>
        {driveMaster ? <DriveVideoCover href={driveMaster} cover={master.coverUrl} title={card.title} testId="production-drive-master"/> : <video data-testid="production-final-player" key={master.id} src={privateMediaUrl(master.playbackUrl)} controls playsInline preload="metadata" aria-label="Мастер Reels"/>}
        {!driveMaster && finalApproved && privateMediaUrl(acceptedReview?.downloadUrl || master.downloadUrl) && <a data-testid="production-download" className={styles.download} href={privateMediaUrl(acceptedReview?.downloadUrl || master.downloadUrl)} download>Скачать оригинальный MP4</a>}
        <MasterInspection key={master.id} job={master} expectedHash={sha}/>
        {typeof caption === "string" && <p><strong>Подпись к публикации</strong><br/>{caption}</p>}
        {acceptedReview && stages.get("reel_art_review") && <><h4>Результат проверки этой версии</h4><JobResult job={acceptedReview} stage={stages.get("reel_art_review")!}/></>}
        {acceptedReview && isCurrent && canConfirm && !playbackConfirmed && <fieldset className={styles.attest}>
          <legend>Приёмка воспроизведения</legend>
          <label><input type="checkbox" checked={reviewAttestation.art} onChange={e => setPlaybackAttestation({...reviewAttestation, id: acceptedReview.id, art: e.target.checked})}/>Я просмотрел(а) эту версию целиком со звуком и принимаю монтаж, движение и звук.</label>
          <label><input type="checkbox" checked={reviewAttestation.editor} onChange={e => setPlaybackAttestation({...reviewAttestation, id: acceptedReview.id, editor: e.target.checked})}/>Я проверил(а) текст, содержание и соответствие замечаниям как редактор.</label>
          <button disabled={busy || !reviewAttestation.art || !reviewAttestation.editor} data-testid="production-confirm-playback" onClick={() => write(`/jobs/${acceptedReview.id}`, {action:"confirmPlayback", renderJobId:master.id, masterSha256:sha, artAccepted:true, editorAccepted:true})}>Подтвердить просмотр и приёмку</button>
        </fieldset>}
        {playbackConfirmed && <p className={styles.accepted}>Просмотр со звуком и редакторская приёмка подтверждены.</p>}
        {acceptedReview && isCurrent && passed && !finalApproved && <button className={styles.primary} data-testid="production-approve-final" disabled={busy} onClick={() => act(acceptedReview,"approveFinal")}>Утвердить финальную версию</button>}
      </>}
      {show("reel_delivery")}
    </Section>}
    <Section id="history" name="История версий и заданий">
      <ol className={styles.history} data-testid="production-version-history">{jobs.map(job => <li key={job.id}><details>
        <summary><span>{stages.get(job.type)?.label || (job.type === "full" ? "Полное производство" : job.type)}</span><time dateTime={job.createdAt}>{when(job.createdAt)}</time><span>{statusLabel[job.status] || job.status}</span></summary>
        <JobState job={job}/>{job.notes && <p>{job.notes}</p>}
        {stages.has(job.type) && <JobResult job={job} stage={stages.get(job.type)!}/>}
      </details></li>)}</ol>
      {!jobs.length && <p>Заданий пока нет.</p>}
    </Section>
    </div>}
    {isReel && <ReelEditDesk key={card.id} card={card} csrf={csrf} refresh={refresh} onExpired={onExpired}
      onBuild={async (instructions,baseJobId) => {
        const type = versionJobs.length ? "reel_revision" : "full";
        const ok = await write("/jobs", {type, notes:instructions.trim(), ...(type === "reel_revision" && baseJobId ? {baseJobId} : {})});
        if (ok) setNotice("Задание добавлено в очередь");
        return ok;
      }} building={busy || (hasFull && !(waitingForReview && versionJobs.length)) || anyActive} hasMaster={versionJobs.length > 0}/>}
  </motion.article>;
}
