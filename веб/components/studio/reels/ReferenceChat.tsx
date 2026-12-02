"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { errorText, productionRequest, statusLabel } from "@/components/studio/production/client";
import { timecode } from "./timecode";
import styles from "./reference-chat.module.css";

type Mode = "source" | "result";
type SourceContext = {assetId?: string; referenceId?: string; jobId?: string; activeSource?: Mode; time?: number};
type Turn = {
  id: string; createdAt: string; message: string; reply: string | null; status: string;
  sourceName?: string | null; resultName?: string | null; time?: number | null; assetId?: string; referenceId?: string; jobId?: string; activeSource?: Mode;
  error?: string; errorCode?: string; evidence?: string;
  contextEvidence?: Partial<Record<Mode, "frames" | "unavailable" | "missing">>;
};
type Props = {cardId: string; csrfToken: string; onUseReply: (reply: string) => void;
  sourceContext: () => SourceContext; pendingSource: boolean; suggestAnalysis: boolean; attachments: ReactNode};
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

const evidenceState = {frames:"кадры доступны", unavailable:"видео недоступно", missing:"нет видео"};

function Conversation({ cardId, csrfToken, onUseReply, sourceContext, pendingSource, suggestAnalysis, attachments }: Props) {
  const base = "/cards/" + encodeURIComponent(cardId) + "/edit-chat";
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

  async function send(message: string, previous?: Turn) {
    if (!csrfToken || posting.current || busy || pendingSource || !message.trim()) return;
    posting.current = true; followLatest.current = true; setSending(true); setError(""); ++sequence.current;
    const text = message.trim();
    const context = previous
      ? {assetId:previous.assetId || undefined, referenceId:previous.referenceId || undefined, jobId:previous.jobId || undefined, activeSource:previous.activeSource, time:previous.time ?? undefined}
      : sourceContext();
    const key = JSON.stringify([text, context.assetId, context.referenceId, context.jobId, context.activeSource]);
    if (request.current?.key !== key) request.current = {key, id: crypto.randomUUID(), context};
    try {
      const result = await productionRequest<{turns: Turn[]}>(base, { method: "POST",
        body: JSON.stringify({ message: text, ...request.current.context, requestId: request.current.id }) }, csrfToken);
      ++sequence.current; setTurns(result.turns); setDraft(""); request.current = null;
    } catch (e) {
      setError(errorText(e));
    } finally {
      posting.current = false; setSending(false);
    }
  }
  const disabled = loading || busy || sending || !csrfToken || !!pendingSource;
  return <section className={styles.chat + " " + styles.montage} aria-label="Монтажный чат">
    <header><h3>Руководитель Reels</h3></header>
    {loading && <p role="status">Открываем историю…</p>}
    {error && <div role="alert">{error} <button type="button" onClick={() => void refresh()}>Обновить</button></div>}
    <ol className={styles.history} aria-live="polite" ref={history} onScroll={e => {
      const list = e.currentTarget;
      followLatest.current = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    }}>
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
          <p>{turn.reply}</p>
          <button type="button" onClick={() => onUseReply(turn.reply!)}>В задание на монтаж</button>
        </div> : <div className={styles.status}>
          {turn.error || statusLabel[turn.status] || turn.status}
          {turn.errorCode && ["auth_required", "astra_unavailable"].includes(turn.errorCode) &&
            <a href={enrollment} target="_blank" rel="noreferrer">Подключить подписку ChatGPT</a>}
          {turn.error && !active(turn) && <button type="button" disabled={disabled} onClick={() => void send(turn.message, turn)}>Повторить</button>}
        </div>}
      </li>)}
    </ol>
    {attachments}
    <form onSubmit={e => { e.preventDefault(); void send(draft); }}>
      <label className={styles.srLabel} htmlFor={"ref-message-" + cardId}>Сообщение</label>
      <textarea id={"ref-message-" + cardId} rows={2} value={draft} maxLength={4000}
        onChange={e => setDraft(e.target.value)} placeholder="Где укоротить паузу или добавить титр?" />
      {pendingSource && <small role="status">Чтобы ИИ получил этот файл, нажмите «Загрузить оригинал».</small>}
      <div className={styles.actions}>
        {suggestAnalysis && !turns.length && <button type="button" disabled={disabled} onClick={() => void send(initialPrompt)}>Разобрать рилс</button>}
        <button type="submit" disabled={disabled || !draft.trim()}>Отправить</button>
      </div>
    </form>
  </section>;
}
