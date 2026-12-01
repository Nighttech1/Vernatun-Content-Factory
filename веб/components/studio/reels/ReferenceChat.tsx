"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, productionRequest, statusLabel } from "@/components/studio/production/client";
import styles from "./reference-chat.module.css";

type Turn = {
  id: string; createdAt: string; message: string; reply: string | null; status: string;
  error?: string; errorCode?: string; evidence?: string; model?: string; reasoning?: string;
};
type Props = { referenceId: string; csrfToken: string | null; onUseReply?: (reply: string) => void; onSaved?: () => void };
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
  return <Conversation key={props.referenceId} {...props} />;
}

function Conversation({ referenceId, csrfToken, onUseReply, onSaved }: Props) {
  const base = "/references-chat/" + encodeURIComponent(referenceId);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<{ message: string; analyze: boolean; id: string } | null>(null);
  const sequence = useRef(0);
  const posting = useRef(false);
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

  async function send(message: string, analyze: boolean) {
    if (!csrfToken || posting.current || busy || !message.trim()) return;
    posting.current = true; setSending(true); setError(""); ++sequence.current;
    const text = message.trim();
    if (!request.current || request.current.message !== text || request.current.analyze !== analyze) {
      request.current = { message: text, analyze, id: crypto.randomUUID() };
    }
    try {
      const result = await productionRequest<{turns: Turn[]}>(base, { method: "POST",
        body: JSON.stringify({ message: text, analyze, requestId: request.current.id }) }, csrfToken);
      ++sequence.current; setTurns(result.turns); setDraft(""); request.current = null; onSaved?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      posting.current = false; setSending(false);
    }
  }
  const disabled = loading || busy || sending || !csrfToken;
  return <section className={styles.chat} aria-label="Чат о рилсе">
    <header><h3>Разбор с ИИ</h3><span>GPT-6.2 Astra · High</span></header>
    <p className={styles.help}>Чат этого прототипа сохраняется в Студии. Можно добавить контекст из другой беседы. Начатый разбор сохраняет прототип в библиотеке.</p>
    {loading && <p role="status">Открываем историю…</p>}
    {error && <div role="alert">{error} <button type="button" onClick={() => void refresh()}>Обновить</button></div>}
    <ol className={styles.history} aria-live="polite">
      {turns.map(turn => <li key={turn.id}>
        <p className={styles.user}><strong>Вы</strong>{turn.message}</p>
        {turn.reply ? <div className={styles.reply}>
          <strong>{turn.model || "ИИ"}{turn.reasoning && " · " + turn.reasoning}</strong>
          {turn.evidence && <small>{evidenceLabels[turn.evidence]}</small>}
          <p>{turn.reply}</p>
          {onUseReply && <button type="button" onClick={() => onUseReply(turn.reply!)}>В бриф рилса</button>}
        </div> : <div className={styles.status}>
          {turn.error || statusLabel[turn.status] || turn.status}
          {turn.errorCode && ["auth_required", "astra_unavailable"].includes(turn.errorCode) &&
            <a href={enrollment} target="_blank" rel="noreferrer">Подключить подписку ChatGPT</a>}
          {turn.error && !active(turn) && <button type="button" disabled={disabled} onClick={() => void send(turn.message, true)}>Повторить</button>}
        </div>}
      </li>)}
    </ol>
    <form onSubmit={e => { e.preventDefault(); void send(draft, false); }}>
      <label htmlFor={"ref-message-" + referenceId}>Сообщение</label>
      <textarea id={"ref-message-" + referenceId} rows={3} value={draft} maxLength={4000}
        onChange={e => setDraft(e.target.value)} placeholder="Что сделало первые две секунды интересными?" />
      <div className={styles.actions}>
        <button type="button" disabled={disabled} onClick={() => void send(initialPrompt, true)}>{turns.length ? "Разобрать заново" : "Разобрать рилс"}</button>
        <button type="submit" disabled={disabled || !draft.trim()}>Отправить</button>
      </div>
    </form>
  </section>;
}
