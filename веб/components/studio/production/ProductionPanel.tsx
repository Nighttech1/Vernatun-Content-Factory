"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Clapperboard, LockKeyhole } from "lucide-react";
import { usesReelEditor } from "../modules";
import {ProductionCard} from "./ProductionCard";
import {useRouter} from "next/navigation";
import { ensureReelDraft, openProductionSession, productionRequest, errorText, ProductionError, type Card, type CardSummary, type Format } from "./client";
import styles from "./production.module.css";


type Session = {configured: boolean; authenticated: boolean; publicDevelopment?: boolean; csrfToken?: string | null};
const emptySession: Session = {configured: true, authenticated: false};

export function ProductionPanel({format, onOwnerAccess, editTarget, onCards}: {format: Format; onOwnerAccess?: (csrf: string | null | undefined) => void; editTarget?: string | null; onCards?: (cards: CardSummary[]) => void}) {
  const reel = usesReelEditor(format.id);
  const editorId = reel && editTarget && editTarget !== "new" ? editTarget : null;
  const opening = useRef<{id:string; result:Promise<{card:Card; session:Session}>} | null>(null);
  const [initialCard,setInitialCard] = useState<Card | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sessionAttempt, setSessionAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function connect() {
      const signal = controller.signal;
      if (editorId) {
        try {
          if (opening.current?.id !== editorId) {
            const result = productionRequest<{card:Card; session:Session}>("/reel-editor/"+encodeURIComponent(editorId));
            opening.current = {id:editorId,result};
            const clear = () => {if (opening.current?.result === result) opening.current = null;};
            void result.then(clear,clear);
          }
          const data = await opening.current.result;
          if (signal.aborted) return;
          if (data.card.id !== editorId || data.card.format !== format.id) throw new Error("Эта карточка относится к другому модулю.");
          setInitialCard(data.card);
          setSession(data.session);
          return;
        } catch (failure) {
          if (signal.aborted) return;
          if (!(failure instanceof ProductionError && [401,503].includes(failure.status))) throw failure;
        }
      }
      const current = await openProductionSession(signal);
      if (!signal.aborted) setSession(current);
    }
    connect().catch(err => { if (!controller.signal.aborted) setError(errorText(err)); });
    return () => controller.abort();
  }, [sessionAttempt,editorId,format.id]);

  const expired = useCallback(() => {
    setSecret("");
    setInitialCard(null);
    if (session?.publicDevelopment) {
      setSession(null);
      setError("");
      setSessionAttempt(n => n + 1);
    } else {
      setSession(emptySession);
      setError("Сессия завершилась. Войдите снова.");
    }
  }, [session?.publicDevelopment]);

  useEffect(() => {
    onOwnerAccess?.(session ? session.csrfToken || null : undefined);
  }, [session, onOwnerAccess]);
  useEffect(() => {
    window.addEventListener("studio-owner-session-expired", expired);
    return () => window.removeEventListener("studio-owner-session-expired", expired);
  }, [expired]);

  async function authenticate(logout: boolean) {
    if (busy) return;
    setBusy(true); setError("");
    try {
      await productionRequest("/session", {method: logout ? "DELETE" : "POST", body: logout ? undefined : JSON.stringify({secret})}, session?.csrfToken ?? undefined);
      setSecret("");
      setInitialCard(null);
      setSession(logout ? emptySession : await productionRequest<Session>("/session"));
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  }

  return <section className={reel ? styles.panel + " " + styles.reelShell : styles.panel} aria-label="Производство" data-testid="studio-production">
    {(!reel || (session?.authenticated && !session.publicDevelopment)) && <header className={styles.header}>
      {!reel && <div className={styles.heading}><Clapperboard size={25} aria-hidden="true"/><div><p className={styles.kicker}>Производство</p><h2>{format.label}</h2></div></div>}
      {session?.authenticated && !session.publicDevelopment && <button type="button" disabled={busy} onClick={() => authenticate(true)}>Выйти</button>}
    </header>}
    {error && <p className={styles.error} role="alert">{error}</p>}
    {!session && (error ? <button onClick={() => {setError(""); setSessionAttempt(n => n + 1);}}>Повторить подключение</button> : editTarget ? <div aria-label="Загрузка монтажной" aria-busy="true" className={styles.editorLoading}/> : <p role="status">Проверяем доступ…</p>)}
    {session && !session.configured && <p role="status">Доступ владельца ещё не настроен на сервере.</p>}
    {session?.configured && !session.authenticated && !session.publicDevelopment && <form className={styles.login} onSubmit={e => {e.preventDefault(); void authenticate(false);}}>
      <LockKeyhole size={18} aria-hidden="true" /><label>Пароль владельца<input autoComplete="current-password" type="password" id="production-create-entry" value={secret} data-testid="production-secret" onChange={e => setSecret(e.target.value)} required /></label>
      <button className={styles.primary} type="submit" data-testid="production-signin" disabled={busy || !secret}>{busy ? "Входим…" : "Войти в производство"}</button>
    </form>}
    {session?.authenticated && session.csrfToken && (reel && editTarget === "new"
      ? <NewReelDraft moduleId={format.id} csrf={session.csrfToken} onExpired={expired}/>
      : editorId ? <ProductionCard key={editorId} id={editorId} initialCard={initialCard} format={format} csrf={session.csrfToken} onExpired={expired}/>
      : <CardLibrary key={format.id} format={format} csrf={session.csrfToken} onExpired={expired} onCards={onCards}/>)}

  </section>;
}

function NewReelDraft({moduleId, csrf, onExpired}: {moduleId: string; csrf: string; onExpired: () => void}) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function create() {
      const signal = controller.signal;
      try {
        setError("");
        const url = new URL(window.location.href);
        let id = url.searchParams.get("draft");
        // Record the creation id in this navigation before any network write. A reload,
        // interrupted response or React remount must always resume the same operation.
        if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
          id = crypto.randomUUID();
          url.searchParams.set("draft", id);
          window.history.replaceState(window.history.state, "", url);
        }
        await ensureReelDraft(id,moduleId,csrf,signal);
        if (!signal.aborted) router.replace("/studio/" + encodeURIComponent(moduleId) + "?edit=" + id,{scroll:false});
      } catch (err) {
        if (signal.aborted) return;
        if (err instanceof ProductionError && err.status === 401) onExpired();
        else setError(errorText(err));
      }
    }
    const start = () => { void create(); };
    if ((document as Document & {prerendering?: boolean}).prerendering) {
      document.addEventListener("prerenderingchange", start, {once:true});
    } else start();
    return () => { controller.abort(); document.removeEventListener("prerenderingchange", start); };
  }, [moduleId, csrf, onExpired, attempt, router]);
  return error
    ? <div role="alert">{error} <button type="button" data-testid="reel-create-retry" onClick={() => setAttempt(n => n+1)}>Повторить создание</button></div>
    : <div aria-label="Создание черновика" aria-busy="true" className={styles.editorLoading}/>;
}

function CardLibrary({format, csrf, onExpired, onCards}: {format: Format; csrf: string; onExpired: () => void; onCards?: (cards: CardSummary[]) => void}) {
  const [cards, setCards] = useState<CardSummary[]>([]);
  useEffect(() => {onCards?.(cards);}, [cards, onCards]);
  const [id, setId] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const createLock = useRef(false);
  const requestId = useRef<{title: string; id: string} | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    productionRequest<{cards: CardSummary[]}>(`/cards?format=${encodeURIComponent(format.id)}`, {signal: controller.signal})
      .then(({cards: rows}) => {
        if (controller.signal.aborted) return;
        setCards(rows); setId(prev => rows.some(card => card.id === prev) ? prev : rows[0]?.id || ""); setError("");
      }).catch(err => {
        if (controller.signal.aborted) return;
        if (err instanceof ProductionError && err.status === 401) onExpired();
        else setError(errorText(err));
      }).finally(() => {if (!controller.signal.aborted) setLoading(false);});
    return () => controller.abort();
  }, [format.id, onExpired, attempt]);

  async function createCard() {
    const name = title.trim();
    if (!name || createLock.current) return;
    createLock.current = true; setBusy(true); setError("");
    try {
      if (requestId.current?.title !== name) requestId.current = {title: name, id: crypto.randomUUID()};
      const newId = requestId.current.id;
      let row: CardSummary;
      try {
        row = await productionRequest<CardSummary>("/cards", {method: "POST", body: JSON.stringify({id: newId, format: format.id, title: name})}, csrf);
      } catch (err) {
        if (!(err instanceof ProductionError && err.status === 409)) throw err;
        // Reuse the original card when the create succeeded but its response was lost.
        const existing = await productionRequest<CardSummary & {format: string}>(`/cards/${newId}`);
        if (existing.format !== format.id || existing.title !== name) throw err;
        row = existing;
      }
      setCards(prev => [row, ...prev.filter(c => c.id !== row.id)]);
      setId(row.id); setTitle(""); requestId.current = null;
    } catch (err) {
      if (err instanceof ProductionError && err.status === 401) onExpired();
      else setError(errorText(err));
    } finally { createLock.current = false; setBusy(false); }
  }

  const reel = usesReelEditor(format.id);
  return <>
    {!reel && <div className={styles.library}>
      <label>Карточка производства<select id="production-card-select" data-testid="production-card-select" value={id} disabled={loading || !cards.length || busy} onChange={e => setId(e.target.value)}>
        {!cards.length && <option value="">{loading ? "Загрузка карточек…" : "Карточек пока нет"}</option>}
        {cards.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
      </select></label>
      <form onSubmit={e => {e.preventDefault(); void createCard();}}>
        <label>Название новой карточки<input id="production-create-entry" data-testid="production-card-title" value={title} onChange={e => setTitle(e.target.value)} maxLength={200} required/></label>
        <button type="submit" className={styles.primary} data-testid="production-create" disabled={loading || busy || !title.trim()}>Создать карточку</button>
      </form>
    </div>}
    {error && <div role="alert" className={styles.error}>{error} <button onClick={() => setAttempt(n => n + 1)}>Обновить список</button></div>}
    {!reel && id && <ProductionCard key={id} id={id} format={format} csrf={csrf} onExpired={onExpired}/>}
  </>;
}
