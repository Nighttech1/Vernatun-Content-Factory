"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { errorText, productionRequest, statusLabel } from "@/components/studio/production/client";
import { timecode } from "./timecode";
import styles from "./reference-chat.module.css";

type Turn = {
  id: string; createdAt: string; message: string; reply: string | null; status: string;
  sourceName?: string; time?: number | null; assetId?: string; referenceId?: string; jobId?: string;
  error?: string; errorCode?: string; evidence?: string; model?: string; reasoning?: string;
};
type SourceContext = {assetId?: string; referenceId?: string; jobId?: string; time?: number};
type ChatTarget = {referenceId: string; cardId?: never} | {cardId: string; referenceId?: never};
type Props = ChatTarget & {csrfToken: string | null; onUseReply?: (reply: string) => void;
  onSaved?: () => void; sourceContext?: () => SourceContext; pendingSource?: boolean; attachments?: ReactNode};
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
  return <Conversation key={props.cardId || props.referenceId} {...props} />;
}

function Conversation({ referenceId, cardId, csrfToken, onUseReply, onSaved, sourceContext, pendingSource, attachments }: Props) {
  const montage = cardId !== undefined;
  const target = montage ? cardId : referenceId;
  const base = montage ? "/cards/" + encodeURIComponent(cardId) + "/edit-chat" : "/references-chat/" + encodeURIComponent(target);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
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
  }, [last?.id, last?.status, last?.reply]);
  const busy = turns.some(active);
  const refresh = useCallback(async () => {
    const version = ++sequence.current;
    try {
      const result = await productionRequest<{turns: Turn[]}>(base);
      if (version === sequence.current) { setTurns(result.turns); setError(""); }
    } catch (e) {
      if (version === sequence.current) setError(errorText(e));
    } finally {
      if (version === sequence.current) setLoading(false);
    }
  }, [base]);

  useEffect(() => {
    void refresh();
    return () => { ++sequence.current; };
  }, [refresh]);
  useEffect(() => {
    if (!busy || sending) return;
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 4000);
    return () => clearInterval(timer);
  }, [busy, sending, refresh]);

  async function send(message: string, analyze: boolean, previous?: Turn) {
    if (!csrfToken || posting.current || busy || pendingSource || !message.trim()) return;
    posting.current = true; followLatest.current = true; setSending(true); setError(""); ++sequence.current;
    const text = message.trim();
    const context = previous
      ? {assetId:previous.assetId || undefined, referenceId:previous.referenceId || undefined, jobId:previous.jobId || undefined, time:previous.time ?? undefined}
      : sourceContext?.() || {};
    const key = JSON.stringify([text, analyze, context.assetId, context.referenceId, context.jobId]);
    if (request.current?.key !== key) request.current = {key, id: crypto.randomUUID(), context};
    try {
      const result = await productionRequest<{turns: Turn[]}>(base, { method: "POST",
        body: JSON.stringify({ message: text, ...(montage ? request.current.context : {analyze}), requestId: request.current.id }) }, csrfToken);
      ++sequence.current; setTurns(result.turns); setDraft(""); request.current = null; onSaved?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      posting.current = false; setSending(false);
    }
  }
  const disabled = loading || busy || sending || !csrfToken || !!pendingSource;
  return <section className={montage ? styles.chat + " " + styles.montage : styles.chat} aria-label={montage ? "Монтажный чат" : "Чат о рилсе"}>
    <header><h3>{montage ? "Руководитель Reels" : "Разбор с ИИ"}</h3>{!montage && <span>GPT-6.2 Astra · High</span>}</header>
    {!montage && <p className={styles.help}>Чат этого прототипа сохраняется в Студии. Можно добавить контекст из другой беседы. Начатый разбор сохраняет прототип в библиотеке.</p>}
    {loading && <p role="status">Открываем историю…</p>}
    {error && <div role="alert">{error} <button type="button" onClick={() => void refresh()}>Обновить</button></div>}
    <ol className={styles.history} aria-live="polite" ref={history} onScroll={e => {
      const list = e.currentTarget;
      followLatest.current = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    }}>
      {turns.map(turn => <li key={turn.id}>
        <p className={styles.user}><strong>Вы</strong>{montage && turn.sourceName && <small>{turn.sourceName}{typeof turn.time === "number" && " · " + timecode(turn.time)}</small>}{turn.message}</p>
        {turn.reply ? <div className={styles.reply}>
          <strong>{montage ? "Руководитель Reels" : (turn.model || "ИИ") + (turn.reasoning ? " · " + turn.reasoning : "")}</strong>
          {turn.evidence && <small>{evidenceLabels[turn.evidence]}</small>}
          <p>{turn.reply}</p>
          {onUseReply && <button type="button" onClick={() => onUseReply(turn.reply!)}>{montage ? "В задание на монтаж" : "В бриф рилса"}</button>}
        </div> : <div className={styles.status}>
          {turn.error || statusLabel[turn.status] || turn.status}
          {turn.errorCode && ["auth_required", "astra_unavailable"].includes(turn.errorCode) &&
            <a href={enrollment} target="_blank" rel="noreferrer">Подключить подписку ChatGPT</a>}
          {turn.error && !active(turn) && <button type="button" disabled={disabled} onClick={() => void send(turn.message, true, turn)}>Повторить</button>}
        </div>}
      </li>)}
    </ol>
    {attachments}
    <form onSubmit={e => { e.preventDefault(); void send(draft, false); }}>
      <label className={montage ? styles.srLabel : undefined} htmlFor={"ref-message-" + target}>Сообщение</label>
      <textarea id={"ref-message-" + target} rows={montage ? 2 : 3} value={draft} maxLength={4000}
        onChange={e => setDraft(e.target.value)} placeholder={montage ? "Где укоротить паузу или добавить титр?" : "Что сделало первые две секунды интересными?"} />
      {pendingSource && <small role="status">Чтобы ИИ получил этот файл, нажмите «Загрузить оригинал».</small>}
      <div className={styles.actions}>
        {!montage && <button type="button" disabled={disabled} onClick={() => void send(initialPrompt, true)}>{turns.length ? "Разобрать заново" : "Разобрать рилс"}</button>}
        <button type="submit" disabled={disabled || !draft.trim()}>Отправить</button>
      </div>
    </form>
  </section>;
}
