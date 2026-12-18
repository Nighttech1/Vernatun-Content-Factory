"use client";

import { MarkdownDocument } from "@/components/studio/documents/MarkdownDocument";

import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, productionRequest, statusLabel } from "@/components/studio/production/client";
import { ReelDictation } from "./ReelDictation";
import { timecode } from "./timecode";
import styles from "./reference-chat.module.css";

type Mode = "source" | "result";
type SourceContext = {assetId?: string; referenceId?: string; jobId?: string; activeSource?: Mode; time?: number};
type Turn = {
  id: string; createdAt: string; message: string; reply: string | null; status: string;
  sourceName?: string | null; resultName?: string | null; time?: number | null; assetId?: string; referenceId?: string; jobId?: string; activeSource?: Mode;
  error?: string; errorCode?: string; evidence?: string; montage?: boolean;
  sourceImport?: {id:string; url?:string; status:string; message?:string};
  planStatus?: "applied" | "conflict" | "unchanged" | "invalid";
  contextEvidence?: Partial<Record<Mode, "frames" | "speech" | "unavailable" | "missing">>;
};
const labels = {views:"Просмотры",likes:"Лайки",comments:"Комментарии",shares:"Пересылки",saves:"Сохранения",reposts:"Репосты"};
type Review = {kind:"published"|"reference"; url?:string; publishedAt?:string; measuredAt?:string; metricsObservedAt?:string}
  & Partial<Record<keyof typeof labels,number|null>>;
type Page = {turns:Turn[]; hasOlder?:boolean; review?:Review};
type Props = {latestBuildId?: string; cardId: string; csrfToken: string; onReplyReady: (turnId: string) => void;
  sourceContext: () => SourceContext; pendingSource: boolean; suggestAnalysis: boolean};
const initialPrompt = "Разбери хук, идею, типографику, анимацию, монтаж и звук. Предложи сценарий похожего Reels для Вернатуна.";
const enrollment = "https://github.com/Nighttech1/Vernatun-Content-Factory/blob/main/shared/studio-worker/RUNBOOK.md#подключение-подписки-chatgpt";
const active = (turn: Turn) => ["queued", "running", "retrying"].includes(turn.status);
const evidenceLabels: Record<string, string> = {
  frames: "По извлечённым кадрам",
  speech: "По расшифровке, без кадров",
  unavailable: "Видео получить не удалось · ответ по описанию",
  history: "По истории беседы",
};

export function ReferenceChat(props: Props) {
  return <Conversation key={props.cardId} {...props} />;
}

const evidenceState = {frames:"кадры доступны", speech:"речь расшифрована", unavailable:"файл недоступен для анализа", missing:"нет файла"};

function Conversation({ latestBuildId, cardId, csrfToken, onReplyReady, sourceContext, pendingSource, suggestAnalysis }: Props) {
  const base = "/cards/" + encodeURIComponent(cardId) + "/edit-chat";
  const [review,setReview] = useState<Review>();
  const stats = (Object.keys(labels) as (keyof typeof labels)[]).flatMap(key => {
    const value = review?.[key];
    return value == null ? [] : [labels[key]+" "+value.toLocaleString("ru-RU")];
  });
  const [turns, setTurns] = useState<Turn[]>([]);
  const [hasOlder,setHasOlder] = useState(false);
  const [readingOlder,setReadingOlder] = useState(false);
  const expanded = useRef(false);
  const [draft, setDraft] = useState("");
  const [partial, setPartial] = useState("");
  const [dictating,setDictating] = useState(false);
  const [voiceKey, setVoiceKey] = useState(0);
  const voiceActive = useRef(false);
  const composer = useRef<HTMLTextAreaElement>(null);
  const messageText = [draft.trimEnd(), partial].filter(Boolean).join(" ");
  const visibleText = partial ? messageText : draft;
  useEffect(() => {
    const field = composer.current;
    if (field && partial) field.scrollTop = field.scrollHeight;
  }, [partial]);

  // Editing or sending takes ownership of the visible words. Late recognition
  // results must never mutate a corrected message or refill a cleared composer.
  function takeText(value: string) {
    if (voiceActive.current) {
      voiceActive.current = false;
      setVoiceKey(key => key + 1);
      setPartial("");
    }
    setDraft(value);
  }
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<{ key: string; id: string; context: SourceContext } | null>(null);
  const sequence = useRef(0);
  const posting = useRef(false);
  const history = useRef<HTMLOListElement>(null);
  const followLatest = useRef(true);
  const last = turns.at(-1);
  useEffect(() => {
    const list = history.current;
    if (list && followLatest.current) list.scrollTop = list.scrollHeight;
  }, [last?.id, last?.status, last?.reply, last?.sourceImport?.message]);
  useEffect(() => {
    const list = history.current;
    if (!list) return;
    const observer = new ResizeObserver(() => {
      if (followLatest.current) list.scrollTop = list.scrollHeight;
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (last?.status === "succeeded") onReplyReady(last.id);
  }, [last?.status, last?.id, onReplyReady]);
  const busy = turns.some(active);
  const imports = turns.filter(t=>t.sourceImport);
  const importing = imports.some(t=>["queued","running","importing"].includes(t.sourceImport!.status));
  const retrying = imports.some(t=>t.sourceImport!.status === "retrying");
  const importState = imports.map(t=>[t.sourceImport!.id,t.sourceImport!.message].join("/")).join("|");
  const previousImports = useRef("");
  useEffect(() => {
    if (importState && previousImports.current !== importState && last) onReplyReady(last.id);
    previousImports.current = importState;
  }, [importState,last,onReplyReady]);
  const applyLatest = useCallback((page:Page) => {
    setReview(page.review);
    if (!expanded.current) {
      setTurns(page.turns); setHasOlder(!!page.hasOlder);
      return;
    }
    setTurns(old => {
      const ids = new Set(page.turns.map(t=>t.id));
      return [...old.filter(t=>!ids.has(t.id)),...page.turns];
    });
  },[]);
  async function readOlder() {
    if (!hasOlder || readingOlder || !turns.length) return;
    setReadingOlder(true); followLatest.current=false;
    const first=turns[0].id;
    try {
      const page=await productionRequest<Page>(base+"?before="+encodeURIComponent(first));
      expanded.current=true;
      setTurns(old=>[...page.turns.filter(t=>!old.some(turn=>turn.id===t.id)),...old]);
      setHasOlder(!!page.hasOlder);
    } catch(e) {setError(errorText(e));}
    finally {setReadingOlder(false);}
  }
  const refresh = useCallback(async () => {
    const version = ++sequence.current;
    try {
      const result = await productionRequest<Page>(base);
      if (version === sequence.current) { applyLatest(result); setError(""); }
    } catch (e) {
      if (version === sequence.current) setError(errorText(e));
    } finally {
      if (version === sequence.current) setLoading(false);
    }
  }, [base,applyLatest]);

  useEffect(() => {
    void refresh();
    return () => { ++sequence.current; };
  }, [refresh, latestBuildId]);
  useEffect(() => {
    if ((!busy && !importing && !retrying) || sending) return;
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, busy || importing ? 4000 : 30000);
    return () => clearInterval(timer);
  }, [busy, importing, retrying, sending, refresh]);

  async function cancelCut(id:string) {
    setSending(true);
    try {
      await productionRequest("/cards/"+encodeURIComponent(cardId)+"/jobs/"+id, {
        method:"POST", body:JSON.stringify({action:"cancel",requestId:crypto.randomUUID()}),
      },csrfToken);
      await refresh();
    } catch(e) { setError(errorText(e)); }
    finally { setSending(false); }
  }

  async function send(message: string, previous?: Turn) {
    if (!csrfToken || posting.current || dictating || busy || pendingSource || !message.trim() || message.trim().length > (previous?.montage ? 12000 : 4000)) return;
    if (voiceActive.current) takeText(visibleText);
    posting.current = true; followLatest.current = true; setSending(true); setError(""); ++sequence.current;
    const text = message.trim();
    const context = previous
      ? {assetId:previous.assetId || undefined, referenceId:previous.referenceId || undefined, jobId:previous.jobId || undefined, activeSource:previous.activeSource, time:previous.time ?? undefined}
      : sourceContext();
    const intent = previous?.montage ? "render" : undefined;
    const key = JSON.stringify([text, intent, context.assetId, context.referenceId, context.jobId, context.activeSource]);
    if (request.current?.key !== key) request.current = {key, id: crypto.randomUUID(), context};
    try {
      const result = await productionRequest<Page>(base, { method: "POST",
        body: JSON.stringify({ message: text, intent, ...request.current.context, requestId: request.current.id }) }, csrfToken);
      ++sequence.current; applyLatest(result); setDraft(""); request.current = null;
    } catch (e) {
      setError(errorText(e));
    } finally {
      posting.current = false; setSending(false);
    }
  }
  const disabled = loading || busy || sending || !csrfToken || !!pendingSource || dictating;
  return <section className={styles.chat + " " + styles.montage} aria-label="Монтажный чат">
    <header><h3>Руководитель Reels</h3>
      {review && <div className={styles.review} data-testid="reel-review">
        <small>{review.kind === "published" ? "Опубликовано" : "Референс"}
          {review.publishedAt && " · "+review.publishedAt.slice(0,10).split("-").reverse().join(".")}
          {review.url && <> · <a href={review.url} target="_blank" rel="noreferrer">Оригинал ↗</a></>}
        </small>
        {stats.length > 0 && <small>{stats.join(" · ")}</small>}
      </div>}
    </header>
    {loading && <p role="status">Открываем историю…</p>}
    <ol className={styles.history} aria-live="polite" ref={history} onScroll={e => {
      const list = e.currentTarget;
      followLatest.current = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    }}>
      {hasOlder && <li><button type="button" disabled={readingOlder} onClick={readOlder}>Предыдущие сообщения</button></li>}
      {turns.map(turn => <li key={turn.id}>
        <p className={styles.user}><strong>Вы</strong>
          {turn.sourceName && <small>Исходник · {turn.sourceName}{turn.activeSource !== "result" && typeof turn.time === "number" && " · " + timecode(turn.time)}</small>}
          {turn.resultName && <small>Результат · {turn.resultName}{turn.activeSource === "result" && typeof turn.time === "number" && " · " + timecode(turn.time)}</small>}
          {turn.message}</p>
        {turn.reply ? <div className={styles.reply}>
          <strong>Руководитель Reels</strong>
          {turn.contextEvidence ? <small>{[
            turn.contextEvidence.source && "Исходник · " + evidenceState[turn.contextEvidence.source],
            turn.contextEvidence.result && "Результат · " + evidenceState[turn.contextEvidence.result],
          ].filter(Boolean).join(" / ")}</small> : turn.evidence && <small>{evidenceLabels[turn.evidence]}</small>}
          <MarkdownDocument>{turn.reply}</MarkdownDocument>
          {turn.planStatus === "applied" && <small>Сценарий обновлён</small>}
          {turn.planStatus === "conflict" && <small>Сценарий уже изменился. Попросите внести правку ещё раз.</small>}
          {turn.planStatus === "invalid" && <small>Не удалось применить правки сценария.</small>}
        </div> : <div className={styles.status}>
          <span role="status">{turn.error || (turn.montage && active(turn) ? (turn.status === "queued" ? "Монтаж в очереди" : "Собираю первую версию") : statusLabel[turn.status]) || turn.status}</span>
          {turn.errorCode && ["auth_required", "astra_unavailable"].includes(turn.errorCode) &&
            <a href={enrollment} target="_blank" rel="noreferrer">Подключить подписку ChatGPT</a>}
          {turn.montage && active(turn) && <button type="button" disabled={sending || !csrfToken}
            onClick={() => void cancelCut(turn.id)}>Отменить монтаж</button>}
          {turn.error && !active(turn) && <button type="button" disabled={disabled} onClick={() => void send(turn.message, turn)}>Повторить</button>}
        </div>}
        {turn.sourceImport && <div className={styles.status} role="status">
          {turn.sourceImport.url && <a href={turn.sourceImport.url} target="_blank" rel="noopener noreferrer">Папка на Диске</a>}
          <span>{turn.sourceImport.message}</span>
        </div>}
      </li>)}
    </ol>
    {error && <div className={styles.failure} role="alert">{error} <button type="button" onClick={() => void refresh()}>Обновить</button></div>}
    <form onSubmit={e => { e.preventDefault(); void send(visibleText); }}>
      <label className={styles.srLabel} htmlFor={"ref-message-" + cardId}>Сообщение</label>
      <textarea id={"ref-message-" + cardId} rows={5} ref={composer} value={visibleText} readOnly={dictating} maxLength={4000}
        onChange={e => takeText(e.target.value)} placeholder={review?.kind === "published" ? "Что сработало и что улучшить в следующем рилсе?" : "Напишите, что нужно сделать с рилсом…"} />
      {visibleText.length > 4000 && <small role="status">Сократите сообщение до 4000 знаков перед отправкой.</small>}
      {pendingSource && <small role="status">Чтобы ИИ получил этот файл, нажмите «Загрузить оригинал».</small>}
      <div className={styles.actions}>
        {suggestAnalysis && !turns.length && <button type="button" disabled={disabled} onClick={() => void send(initialPrompt)}>Разобрать рилс</button>}
        <ReelDictation key={voiceKey} cardId={cardId} csrf={csrfToken} disabled={loading || sending || !csrfToken} onBusy={active => {
            if (active) voiceActive.current = true;
            setDictating(active);
          }}
          onPartial={text => {if (voiceActive.current) setPartial(text);}}
          onTranscript={text => {
            if (!voiceActive.current) return;
            setPartial(""); setDraft(old => [old.trimEnd(),text].filter(Boolean).join(" "));
          }}/>
        <button type="submit" disabled={disabled || !visibleText.trim() || visibleText.length > 4000}>Отправить</button>
      </div>
    </form>
  </section>;
}
