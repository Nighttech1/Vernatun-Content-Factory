import type { ProductionAsset, ProductionCard, ProductionJob, ProductionLink, ProductionRole } from "@/lib/studio-production/server-contract";

export const productionApi = "/api/studio-production";

export class ProductionError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function productionRequest<T>(path: string, init: RequestInit = {}, csrf?: string): Promise<T> {
  const headers = new Headers(init.headers);
  if (typeof init.body === "string") headers.set("Content-Type", "application/json");
  if (csrf) headers.set("X-Growth-CSRF", csrf);
  const response = await fetch(productionApi + path, { ...init, headers, cache: "no-store", credentials: "same-origin" });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 403 && data?.error === "csrf_forbidden" && typeof window !== "undefined") {
      window.dispatchEvent(new Event("studio-owner-session-expired"));
    }
    throw new ProductionError(response.status, data?.message || data?.error || `Ошибка сервера (${response.status})`);
  }
  return data as T;
}

export async function ensureReelDraft(id: string, format: string, csrf: string, signal?: AbortSignal) {
  try {
    await productionRequest("/cards", {method:"POST", signal,
      body:JSON.stringify({id,format,title:format === "youtube-shorts" ? "Новый Shorts" : "Новый рилс"})},csrf);
  } catch (failure) {
    if (!(failure instanceof ProductionError && failure.status === 409)) throw failure;
    const existing = await productionRequest<CardSummary & {format:string}>("/cards/"+id,{signal});
    if (existing.format !== format) throw failure;
  }
}

type ProductionSession = {
  configured: boolean;
  authenticated: boolean;
  publicDevelopment?: boolean;
  csrfToken?: string | null;
};

async function readOrOpenSession(resume: boolean) {
  if (resume) {
    try {
      return await productionRequest<ProductionSession>("/session", {
        method:"POST",body:JSON.stringify({resume:true}),
      });
    } catch (error) {
      // Clients and servers may briefly be on different versions during a deploy.
      if (!(error instanceof ProductionError && [400,422,503].includes(error.status))) throw error;
    }
  }
  const current = await productionRequest<ProductionSession>("/session");
  if (!current.configured || !current.publicDevelopment || current.authenticated) return current;
  const opened = await productionRequest<ProductionSession>("/session", {
    method: "POST", body: JSON.stringify({publicDevelopment: true}),
  });
  // A rolling upgrade may still return a legacy session without its access mode.
  if (opened.authenticated && opened.publicDevelopment && opened.csrfToken) return opened;
  const session = await productionRequest<ProductionSession>("/session");
  if (!session.authenticated) throw new Error("Чтобы открыть Студию, разрешите cookies для этого сайта.");
  return session;
}

// Several settings panels mount together. Issue one cookie so their CSRF tokens match.
let openingSession: Promise<ProductionSession> | undefined;
export async function openProductionSession(signal: AbortSignal, resume=false) {
  signal.throwIfAborted();
  openingSession ??= readOrOpenSession(resume).finally(() => { openingSession = undefined; });
  const session = await openingSession;
  signal.throwIfAborted();
  return session;
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : "Не удалось связаться со студией.";
}

export function privateMediaUrl(raw: unknown) {
  if (typeof raw !== "string" || typeof window === "undefined") return undefined;
  try {
    const url = new URL(raw, window.location.origin);
    if (url.origin === window.location.origin && url.pathname.startsWith(productionApi + "/")) return url.href;
  } catch { /* Invalid artifact metadata has no link. */ }
  return undefined;
}

export function driveUrl(raw: unknown) {
  if (typeof raw !== "string") return undefined;
  try {
    const url = new URL(raw);
    if (url.origin !== "https://drive.google.com" || url.username || url.password) return undefined;
    const id = /^\/file\/d\/([A-Za-z0-9_-]{1,160})\/view$/.exec(url.pathname)?.[1]
      || (url.pathname === "/open" ? url.searchParams.get("id") : null);
    if (id && /^[A-Za-z0-9_-]{1,160}$/.test(id)) return `https://drive.google.com/file/d/${id}/view`;
  } catch { /* A delivery without a verified URL stays local. */ }
  return undefined;
}

export type Role = ProductionRole;
export type Stage = { id: string; label: string; requires: string[]; outputs: {key: string; label: string; kind: string}[]; approval?: boolean; engine?: string; availability?: string; availabilityNote?: string };
export type Format = {id: string; label: string; moduleIds: string[]; stages: Stage[]; fullMode: boolean; acceptsBackground?: boolean};
export type Asset = ProductionAsset;
export type Card = ProductionCard;
export type LinkRef = ProductionLink;
export type Job = ProductionJob;
export type CardSummary = Pick<Card, "id" | "title" | "archiveUrl"> & {tags?: string[]; brief?: string; coverUrl?: string | null; previewUrl?: string | null; previewPermalink?: string | null};

export function fileSize(size: number) {
  return size >= 1024 * 1024 * 1024 ? `${(size / 1024 ** 3).toFixed(2)} ГБ` : `${(size / 1024 ** 2).toLocaleString("ru-RU", {maximumFractionDigits: 2})} МБ`;
}

export const statusLabel: Record<string, string> = {
  waiting_approval: "Ожидает согласования", queued: "В очереди", running: "В работе", retrying: "Повторная попытка", succeeded: "Готово", failed: "Ошибка",
  cancelled: "Остановлено", waiting_material: "Ожидает материал",
};

export function activeJob(job: Job) {
  return ["queued", "running", "retrying"].includes(job.status);
}
