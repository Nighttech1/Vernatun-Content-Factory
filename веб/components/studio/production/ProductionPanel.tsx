"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Clapperboard, LockKeyhole } from "lucide-react";
import { usesReelEditor } from "../modules";
import dynamic from "next/dynamic";
import { ensureReelDraft, openProductionSession, productionRequest, errorText, ProductionError, type Card, type CardSummary, type Format } from "./client";
import styles from "./production.module.css";


// Keep the editing desk, uploaders and media tooling out of the gallery bundle.
const ProductionCard = dynamic(() => import("./ProductionCard").then(m => m.ProductionCard), {
  loading: () => <div aria-label="Загрузка монтажной" aria-busy="true" className={styles.editorLoading}/>,
});

type Session = {configured: boolean; authenticated: boolean; publicDevelopment?: boolean; csrfToken?: string | null};
type Publication = {id: string; title: string; origin?:string; code?:string; views?:number; likes?:number; shares?:number; comments?:number; saves?:number};
const emptySession: Session = {configured: true, authenticated: false};

export function ProductionPanel({format, onOwnerAccess, editTarget, draftId, onCards, publication, referenceId}: {format: Format; referenceId?: string; publication?: Publication | null; onOwnerAccess?: (csrf: string | null | undefined) => void; editTarget?: string | null; draftId?:string; onCards?: (cards: CardSummary[]) => void}) {
  const reel = usesReelEditor(format.id);
  const editorId = editTarget && editTarget !== "new" ? editTarget : null;
  const opening = useRef<{id:string; result:Promise<{card:Card; session:Session}>} | null>(null);
  const [initialCard,setInitialCard] = useState<Card | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sessionAttempt, setSessionAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    if (reel && (editTarget || referenceId || publication?.origin)) {
      // Start the editor bundle during the API round trip instead of after it.
      void import("./ProductionCard").catch(()=>{});
    }
    async function connect() {
      const signal = controller.signal;
      if (editorId && reel) {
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
      const current = await openProductionSession(signal, reel);
      if (!signal.aborted) setSession(current);
    }
    connect().catch(err => { if (!controller.signal.aborted) setError(errorText(err)); });
    return () => controller.abort();
  }, [sessionAttempt,editorId,format.id,reel,editTarget,referenceId,publication?.origin]);

  const expired = useCallback(() => {
    setSecret("");
    setInitialCard(null);
    onOwnerAccess?.(null);
    if (session?.publicDevelopment) {
      setSession(null);
      setError("");
      setSessionAttempt(n => n + 1);
    } else {
      setSession(emptySession);
      setError("Сессия завершилась. Войдите снова.");
    }
  }, [session?.publicDevelopment,onOwnerAccess]);

  useEffect(() => {
    if (session || error) onOwnerAccess?.(session?.csrfToken || null);
  }, [session, onOwnerAccess, error]);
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
    {!session && (error ? <button onClick={() => {setError(""); setSessionAttempt(n => n + 1);}}>Повторить подключение</button> : editTarget || referenceId || publication?.origin ? <div aria-label="Загрузка монтажной" aria-busy="true" className={styles.editorLoading}/> : <p role="status">Проверяем доступ…</p>)}
    {session && !session.configured && <p role="status">Доступ владельца ещё не настроен на сервере.</p>}
    {session?.configured && !session.authenticated && !session.publicDevelopment && <form className={styles.login} onSubmit={e => {e.preventDefault(); void authenticate(false);}}>
      <LockKeyhole size={18} aria-hidden="true" /><label>Пароль владельца<input autoComplete="current-password" type="password" id="production-create-entry" value={secret} data-testid="production-secret" onChange={e => setSecret(e.target.value)} required /></label>
      <button className={styles.primary} type="submit" data-testid="production-signin" disabled={busy || !secret}>{busy ? "Входим…" : "Войти в производство"}</button>
    </form>}
    {session?.authenticated && session.csrfToken && (reel && editTarget === "new" && draftId
      ? <NewReelDraft format={format} id={draftId} csrf={session.csrfToken} onExpired={expired}/>
      : editorId ? <ProductionCard key={editorId} id={editorId} initialCard={initialCard} format={format} csrf={session.csrfToken} onExpired={expired}/>
      : referenceId || publication?.origin ? <ReelReview format={format} csrf={session.csrfToken} onExpired={expired} publication={publication} referenceId={referenceId}/>
      : <CardLibrary key={format.id} publication={publication} format={format} csrf={session.csrfToken} onExpired={expired} onCards={onCards}/>)}

  </section>;
}

function ReelReview({format,csrf,onExpired,publication,referenceId}: {
  format:Format; csrf:string; onExpired:()=>void; publication?:Publication|null; referenceId?:string;
}) {
  const [card,setCard] = useState<Card>();
  const [error,setError] = useState("");
  const [attempt,retry] = useState(0);
  useEffect(() => {
    const ac = new AbortController();
    const signal = ac.signal;
    async function open() {
      try {
        setError("");
        let result:Card;
        if (referenceId) {
          const linked = await productionRequest<CardSummary>("/prototypes/"+encodeURIComponent(referenceId)+"/draft",
            {method:"POST", body:JSON.stringify({analysis:true}), signal}, csrf);
          result = await productionRequest<Card>("/cards/"+encodeURIComponent(linked.id),{signal});
        } else if (publication?.origin) {
          const {origin,title,code,views,likes,shares,comments,saves} = publication;
          result = await productionRequest<Card>("/reel-publication",
            {method:"POST", body:JSON.stringify({id:origin,title,code,views,likes,shares,comments,saves}), signal}, csrf);
        } else return;
        if (signal.aborted) return;
        if (result.format !== format.id) throw new Error("Эта карточка относится к другому модулю.");
        setCard(result);
      } catch (e) {
        if (signal.aborted) return;
        if (e instanceof ProductionError && e.status === 401) onExpired();
        else setError(errorText(e));
      }
    }
    if ((document as Document & {prerendering?:boolean}).prerendering)
      document.addEventListener("prerenderingchange",open,{once:true});
    else void open();
    return () => { ac.abort(); document.removeEventListener("prerenderingchange",open); };
  },[format.id,csrf,referenceId,publication,onExpired,attempt]);
  if (card) return <ProductionCard id={card.id} initialCard={card} format={format} csrf={csrf} onExpired={onExpired}/>;
  return error ? <div role="alert">{error} <button type="button" onClick={()=>retry(n=>n+1)}>Повторить</button></div>
    : <div aria-label="Загрузка монтажной" aria-busy="true" className={styles.editorLoading}/>;
}

function NewReelDraft({format, id, csrf, onExpired}: {format:Format; id:string; csrf:string; onExpired:() => void}) {
  const [created,setCreated] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function create() {
      const signal = controller.signal;
      try {
        setError("");
        await ensureReelDraft(id,format.id,csrf,signal);
        if (signal.aborted) return;
        // The protected editor mounts here. No second Next navigation can race the committed POST.
        window.history.replaceState(null,"",`/studio/${encodeURIComponent(format.id)}?edit=${id}`);
        setCreated(true);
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
  }, [format.id,id,csrf,onExpired,attempt]);
  if (created) return <ProductionCard id={id} format={format} csrf={csrf} onExpired={onExpired}/>;
  return error
    ? <div role="alert">{error} <button type="button" data-testid="reel-create-retry" onClick={() => setAttempt(n => n+1)}>Повторить создание</button></div>
    : <div aria-label="Создание черновика" aria-busy="true" className={styles.editorLoading}/>;
}

function CardLibrary({format, csrf, onExpired, onCards, publication}: {format: Format; publication?: Publication | null; csrf: string; onExpired: () => void; onCards?: (cards: CardSummary[]) => void}) {
  const [cards, setCards] = useState<CardSummary[]>([]);

  const [id, setId] = useState("");
  const [title, setTitle] = useState(publication?.title ?? "");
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
        setCards(rows);
        onCards?.(rows);
        setId(prev => {
          const requested = publication?.id ?? prev;
          if (rows.some(card => card.id === requested)) return requested;
          return publication ? "" : rows[0]?.id || "";
        });
        setError("");
      }).catch(err => {
        if (controller.signal.aborted) return;
        if (err instanceof ProductionError && err.status === 401) onExpired();
        else setError(errorText(err));
      }).finally(() => {if (!controller.signal.aborted) setLoading(false);});
    return () => controller.abort();
  }, [format.id, onExpired, attempt, publication,onCards]);

  async function createCard() {
    const name = title.trim();
    if (!name || createLock.current) return;
    createLock.current = true; setBusy(true); setError("");
    try {
      if (requestId.current?.title !== name) requestId.current = {title: name, id: publication?.id ?? crypto.randomUUID()};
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
    {(publication ? !id && !loading : !reel) && <div className={styles.library}>
      {!publication && <label>Карточка производства<select id="production-card-select" data-testid="production-card-select" value={id} disabled={loading || !cards.length || busy} onChange={e => setId(e.target.value)}>
        {!cards.length && <option value="">{loading ? "Загрузка карточек…" : "Карточек пока нет"}</option>}
        {cards.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
      </select></label>}
      <form onSubmit={e => {e.preventDefault(); void createCard();}}>
        <label>Название новой карточки<input id="production-create-entry" data-testid="production-card-title" value={title} onChange={e => setTitle(e.target.value)} maxLength={200} required/></label>
        <button type="submit" className={styles.primary} data-testid="production-create" disabled={loading || busy || !title.trim()}>Создать карточку</button>
      </form>
    </div>}
    {error && <div role="alert" className={styles.error}>{error} <button onClick={() => setAttempt(n => n + 1)}>Обновить список</button></div>}
    {(!reel || publication) && id && <ProductionCard key={id} id={id} format={format} csrf={csrf} onExpired={onExpired}/>}
  </>;
}
