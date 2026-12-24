import { queueResponse } from "@/lib/articles/queue";
import { liveSpeech } from "./live-speech";
import { publishedReel, reelPublication } from "./reel-publications";
import { intelligenceRoute } from "./intelligence";
import { designFonts, designAnimations } from "./card-design";
import { spawn } from "node:child_process";
import { constants, type ReadStream } from "node:fs";
import { open, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { z } from "zod";
import { maintainPrototypes, prototypeRoute } from "./prototypes";
import { getWorkspaceAuth, issueSession, openDevelopmentSession, readWorkspaceJson, requireWorkspaceMutation, requireWorkspaceOrigin, revokeSession, type OwnerSessionStore, SESSION_COOKIE } from "@/lib/growth-center/workspace-auth";
import { WorkspaceError } from "@/lib/growth-center/workspace-store";

export const CHUNK = 768 * 1024;
const slug = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const noStore = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const supported = ["video/mp4", "video/quicktime", "video/webm", "video/x-matroska", "video/x-msvideo", "audio/mpeg", "audio/wav", "audio/x-wav", "audio/mp4", "audio/x-m4a", "audio/ogg", "application/ogg", "audio/webm", "audio/flac", "audio/aac", "image/png", "image/jpeg", "image/webp", "application/octet-stream"] as const;
const fileLabel = z.string().trim().min(1).max(200).regex(/^[^/\\\x00-\x1f\x7f]+$/);
const note = z.string().max(12000);
const links = z.array(z.object({ url: z.string().max(2000).refine(value => {
  try {
    const u = new URL(value);
    return u.protocol === "https:" && !u.username && !u.password && !u.port &&
      /(^|\.)(instagram\.com|tiktok\.com|youtube\.com|youtu\.be)$/.test(u.hostname);
  } catch { return false; }
}), comment: note.default("") }).strict()).max(32);
const cardFields = z.object({ title: z.string().trim().min(1).max(240), brief: note, links }).strict();
const card = cardFields.extend({ brief: note.default(""), links: links.default([]) });
const hasFields = (value: object) => Object.keys(value).length > 0;
const textStyle = z.object({
  font: z.enum(designFonts),
  animation: z.enum(designAnimations),
  size: z.number().int().min(12).max(240),
  color: z.string().regex(/^#[0-9a-f]{6}$/i).transform(value => value.toUpperCase()),
}).partial().strict().refine(hasFields);
const hookStyle = z.object({
  intro: z.boolean(),
  animation: z.union([z.literal("inherit"), z.enum(designAnimations)]),
  duration: z.number().min(0.1).max(3),
}).partial().strict().refine(hasFields);
const cardPatch = cardFields.partial().extend({
  tags: z.array(z.string().trim().min(1).max(40)).max(16).optional(),
  design: z.object({title:textStyle, heading:textStyle, body:textStyle, hook:hookStyle})
    .partial().strict().refine(hasFields).optional(),
}).strict();
const upload = z.object({
  name: fileLabel, size: z.number().int().min(1).max(8 * 1024 ** 3), mime: z.enum(supported),
  role: z.enum(["reference", "footage", "voice", "music", "background"]), comment: note.default(""), rights: z.string().max(2000).optional(),
}).strict();
function driveSource(raw: string) {
  try {
    const url = new URL(raw);
    if (url.origin !== "https://drive.google.com" || url.username || url.password) return undefined;
    const folderId = /^\/(?:drive\/(?:u\/\d+\/)?)?folders\/([A-Za-z0-9_-]{1,160})\/?$/.exec(url.pathname)?.[1];
    if (folderId) return {id:folderId, folder:true};
    const id = /^\/file\/d\/([A-Za-z0-9_-]+)(?:\/(?:view|preview))?\/?$/.exec(url.pathname)?.[1]
      || (url.pathname === "/open" ? url.searchParams.get("id") : null);
    if (id && /^[A-Za-z0-9_-]{1,160}$/.test(id)) return {id, folder:false};
  } catch { /* A Drive file is identified by its canonical ID; arbitrary URLs never reach the worker. */ }
}
const driveInput = z.object({
  requestId: z.string().uuid(), role: z.enum(["reference","footage","voice","music"]), url: z.string().max(2000), comment: note.default(""),
  rights: z.string().trim().max(2000).optional(),
}).strict().refine(input => input.role !== "music" || !!input.rights);
const job = z.object({ type: z.string().regex(slug), notes: note.default(""), requestId: z.string().uuid(),
  baseJobId: z.string().uuid().optional() }).strict().refine(input => !input.baseJobId || input.type === "reel_revision");
const shot = z.object({id:z.string().uuid(), text:z.string().max(1000), scene:z.string().max(300), timing:z.string().max(100), done:z.boolean()}).strict();
const shootPlan = z.object({revision:z.number().int().nonnegative(),script:note,shots:z.array(shot).max(100)}).strict()
  .refine(value => new Set(value.shots.map(item => item.id)).size === value.shots.length);
const command = z.object({
  action: z.enum(["cancel", "retry", "approveScript", "approveFinal"]), requestId: z.string().uuid(), notes: note.default(""),
}).strict();
const action = z.union([command, z.object({
  action: z.literal("confirmPlayback"), requestId: z.string().uuid(), renderJobId: z.string().uuid(), masterSha256: z.string().regex(/^[0-9a-f]{64}$/),
  artAccepted: z.literal(true), editorAccepted: z.literal(true), notes: note.default(""),
}).strict()]);
const sessionStore: OwnerSessionStore = {
  async findSession(id) { const result = await store("findSession", { id }); return result.session as Awaited<ReturnType<OwnerSessionStore["findSession"]>>; },
  async addSession(session) { await store("addSession", { session }); },
  async revokeSession(id) { await store("revokeSession", { id }); },
};
const studioEnv = () => ({
  VERNATUN_PUBLIC_DEVELOPMENT: process.env.VERNATUN_PUBLIC_DEVELOPMENT,
  NODE_ENV: process.env.NODE_ENV, OWNER_LOGIN_SCOPE: "studio", GROWTH_ADMIN_SECRET: process.env.STUDIO_ADMIN_SECRET ?? process.env.GROWTH_ADMIN_SECRET,
  GROWTH_ALLOWED_ORIGIN: process.env.STUDIO_ALLOWED_ORIGIN ?? process.env.GROWTH_ALLOWED_ORIGIN,
});
function authRequest(request: Request) {
  const headers = new Headers(request.headers);
  const cookie = (headers.get("cookie") || "").split(";").map(s => s.trim()).find(s => s.startsWith("studio_production_session="));
  headers.set("cookie", cookie ? cookie.replace("studio_production_session=", SESSION_COOKIE + "=") : "");
  return new Request(request.url, { headers });
}
function fail(code: string, status: number): never { throw new WorkspaceError(code, status); }
function json(data: unknown, extra: HeadersInit = {}) { return Response.json(data, { headers: { ...noStore, ...extra } }); }
async function body<T>(request: Request, schema: z.ZodType<T>, maxBytes?: number) {
  const result = schema.safeParse(await readWorkspaceJson(request, maxBytes));
  if (!result.success) fail("invalid_parameters", 422);
  return result.data;
}
const messages: Record<string, string> = {
  reel_archived: "Рилс завершён. Для нового монтажа создайте отдельную карточку.",
  invalid_intelligence_settings: "Проверьте значения настроек разведки.",
  intelligence_filter_conflict: "Условия съёмки несовместимы со всеми выбранными профилями.",
  intelligence_settings_changed: "Настройки уже изменены в другой вкладке. Загрузите текущую версию.",
  intelligence_settings_too_large: "Сократите объём поисковых промптов.",
  brief_too_long: "Текст задания вместе с ответом превышает 12 000 знаков. Сократите задание и повторите.",
  invalid_prototype_url: "Вставьте прямую ссылку на Instagram Reel или файл Google Диска.",
  authentication_required: "Войдите как владелец Студии.", invalid_credentials: "Ключ владельца не принят.",
  workspace_auth_not_configured: "Не настроен вход владельца на сервере.", csrf_forbidden: "Обновите сессию владельца.",
  plan_conflict: "План уже изменился. Обновите его перед сохранением.", dictation_busy: "Дождитесь распознавания предыдущей записи.",
  chat_busy: "Дождитесь ответа на предыдущее сообщение.",
  chat_limit: "Эта беседа достигла лимита сохранённых сообщений.",
  dictation_space: "Недостаточно места для распознавания голоса. Запись можно прослушать и повторить позже.",
  invalid_parameters: "Проверьте поля карточки или файла.", limit_reached: "Недостаточно свободного места или достигнут лимит Студии.",
  source_archive_unsupported: "Выберите ZIP в разделе «Исходники». Браузер загрузит файлы из архива по отдельности.",
  disk_space: "На монтажном томе не хватает места для этого файла.",
  offset_conflict: "Позиция загрузки изменилась. Продолжите с подтверждённого байта.", invalid_media: "Файл не распознан как поддерживаемое видео, аудио или изображение.",
  probe_unavailable: "ffprobe на сервере недоступен.", job_not_ready: "Сначала завершите предыдущий этап и согласование.",
  music_rights_required: "Укажите разрешение на использование музыки.",
  invalid_reel_folder: "Вставьте ссылку на папку Google Диска. Ссылка на отдельный файл сюда не подходит.",
  reel_folder_missing: "Выберите папку в настройках рилсов.",
  reel_folder_conflict: "Папка уже изменена в другом окне. Обновите настройки.",
  invalid_drive_source: "Вставьте ссылку Google Диска на аудио, видео или папку с исходниками.",
  waiting_material: "Добавьте видео или фото в «Исходники» либо укажите папку Google Диска в настройках Reels.",
  drive_import_pending: "Дождитесь проверки исходников с Google Диска.",
  engine_unavailable: "Для этого этапа монтажный движок ещё не подключён.", job_already_active: "У карточки уже есть активное задание.",
  master_not_approved: "Скачивание мастера откроется после утверждения проверенной версии.",
  tag_exists: "Такой тег уже существует. Выберите другое название.",
  not_found: "Запись не найдена.", id_conflict: "Этот идентификатор уже используется.", studio_unavailable: "Сервер Студии временно недоступен.",
};
export async function handleStudio(request: Request, parts: string[]) {
  try {
    if (parts.length === 1 && parts[0] === "session") return await session(request);
    if (request.method === "GET" || request.method === "HEAD") {
      const auth = await getWorkspaceAuth(authRequest(request), studioEnv(), sessionStore);
      if (!auth.authenticated) fail(auth.configured ? "authentication_required" : "workspace_auth_not_configured", auth.configured ? 401 : 503);
      if (parts[0] === "articles") {
        if ("developmentSession" in auth) fail("authentication_required", 401);
        return await queueResponse(parts.slice(1));
      }
      if (parts[0] === "reel-editor" && parts.length === 2 && slug.test(parts[1])) {
        return json({card:await store("card", {cardId:parts[1]}), session:{
          configured:auth.configured, authenticated:auth.authenticated, csrfToken:auth.csrfToken,
          publicDevelopment:studioEnv().VERNATUN_PUBLIC_DEVELOPMENT === "1",
        }});
      }
    } else { await requireWorkspaceMutation(authRequest(request), studioEnv(), sessionStore); }
    return await dispatch(request, parts);
  } catch (error) {
    const code = error instanceof WorkspaceError ? error.code : "studio_unavailable";
    return Response.json({ error: code, message: messages[code] || "Операция Студии не выполнена." },
      { status: error instanceof WorkspaceError ? error.status : 503, headers: noStore });
  }
}
const cookieScope = (cookie: string) => cookie.replace(SESSION_COOKIE + "=", "studio_production_session=").replace("Path=/api/growth-workspace", "Path=/api/studio-production");
async function session(request: Request) {
  const env = studioEnv();
  const publicDevelopment = env.VERNATUN_PUBLIC_DEVELOPMENT === "1";
  const scoped = authRequest(request);
  if (request.method === "GET") {
    const { authenticated, configured, csrfToken } = await getWorkspaceAuth(scoped, env, sessionStore);
    return json({ authenticated, configured, csrfToken, publicDevelopment });
  }
  if (request.method === "POST") {
    requireWorkspaceOrigin(request, env);
    const input = await body(request, z.union([
      z.object({ publicDevelopment: z.literal(true) }).strict(),
      z.object({ resume: z.literal(true) }).strict(),
      z.object({ secret: z.string().min(1).max(1024) }).strict(),
    ]));
    if ("resume" in input) {
      // Check the current signed session before issuing a development cookie.
      // Opening the gallery must never replace an owner's session or bypass sign-in.
      const {authenticated,configured,csrfToken} = await getWorkspaceAuth(scoped, env, sessionStore);
      if (authenticated || !configured || !publicDevelopment)
        return json({authenticated,configured,csrfToken,publicDevelopment});
      const opened = openDevelopmentSession(scoped, env, sessionStore);
      return json({configured,authenticated:true,csrfToken:opened.csrfToken,publicDevelopment},
        {"Set-Cookie":cookieScope(opened.cookie)});
    }
    const result = "publicDevelopment" in input
      ? await openDevelopmentSession(scoped, env, sessionStore)
      : await issueSession(scoped, input.secret, env, sessionStore);
    return json({ configured: true, authenticated: true, csrfToken: result.csrfToken, publicDevelopment }, { "Set-Cookie": cookieScope(result.cookie) });
  }
  if (request.method === "DELETE") return json({ authenticated: false }, { "Set-Cookie": cookieScope(await revokeSession(scoped, env, sessionStore)) });
  fail("not_found", 404);
}

const root = () => path.resolve(process.env.STUDIO_PRODUCTION_ROOT || "/var/lib/vernatun-content");
export async function publishedReelExclusions() {
  const result = await store("publishedReelExclusions");
  return new Set(z.array(z.string()).parse(result.ids));
}

export async function listProductionPlanDrafts() {
  const result = await store("planCards");
  return z.array(z.object({ id: z.string(), title: z.string(), format: z.string(), tags: z.array(z.string()) })).parse(result.cards);
}

import { instagramTeam } from "@/lib/growth-center/instagram-team";
async function store(op: string, params: Record<string, unknown> = {}) {
  const team = ["job","action","changeStory","sendEditChat","sendReferenceChat"].includes(op)
    ? await instagramTeam().catch(()=>undefined) : undefined;
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    // Explicit child environment excludes app credentials. Only this trusted script can be launched.
    const child = spawn("python3", [path.join(process.cwd(), "scripts/studio-production-store.py")], {
      env: { NODE_ENV: process.env.NODE_ENV, PATH: process.env.PATH, STUDIO_PRODUCTION_ROOT: root(), STUDIO_REPO_ROOT: process.env.STUDIO_REPO_ROOT || path.resolve(".."),
        GROWTH_WORKSPACE_DATA_DIR: process.env.GROWTH_WORKSPACE_DATA_DIR,
        STUDIO_QUOTA_BYTES: process.env.STUDIO_QUOTA_BYTES, STUDIO_MIN_FREE_BYTES: process.env.STUDIO_MIN_FREE_BYTES },
      stdio: ["pipe", "pipe", "ignore"], timeout: op === "append" || op === "uploadStatus" ? 900000 : 180000,
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 6 * 1024 ** 2) child.kill();
      else chunks.push(chunk);
    });
    child.on("error", reject);
    child.stdin.on("error", () => { /* exit handles subprocess failure */ });
    child.on("close", status => {
      try {
        if (status !== 0) throw new Error("storage");
        const result = JSON.parse(Buffer.concat(chunks).toString());
        if (result.error && typeof result.status === "number") throw new WorkspaceError(result.error, result.status);
        resolve(result);
      } catch (error) { reject(error); }
    });
    child.stdin.end(JSON.stringify({ op, ...params, instagramTeam:team }));
  });
}
async function chunkBody(req: Request, limit = CHUNK) {
  const size = Number(req.headers.get("Content-Length"));
  if (size > limit) fail("body_too_large", 413);
  const reader = req.body?.getReader();
  if (!reader) fail("invalid_parameters", 422);
  let total = 0;
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) { await reader.cancel(); fail("body_too_large", 413); }
    chunks.push(value);
  }
  if (!total) fail("invalid_parameters", 422);
  return Buffer.concat(chunks).toString("base64");
}

async function dispatch(req: Request, p: string[]) {
  const method = req.method;
  if (p.length === 2 && p[0] === "reel-covers" && method === "GET") {
    const { reelCover } = await import("./reel-covers");
    return reelCover(p[1]);
  }
  if (p.length === 2 && p[0] === "design-samples" && method === "GET") {
    const font = z.enum(designFonts).safeParse(p[1]);
    if (!font.success) fail("not_found",404);
    const suffix = new URL(req.url).searchParams.get("effect") === "typewriter" ? "-typewriter.png" : ".png";
    const sample = path.join("/opt/vernatun-media/fonts/samples", font.data + suffix);
    const png = await readFile(sample).catch(()=>fail("not_found",404));
    return new Response(new Uint8Array(png),{headers:{"Content-Type":"image/png","Cache-Control":"private, max-age=3600","X-Content-Type-Options":"nosniff"}});
  }
  if (p.length === 2 && p[0] === "intelligence" && p[1] === "outcomes") {
    const {outcomeRoute}=await import("./intelligence-outcomes");
    return json(await outcomeRoute(req,store));
  }
  if (p.length === 1 && p[0] === "reel-publication" && method === "POST") {
    const input = await body(req, publishedReel);
    const data = await reelPublication(input, true);
    if (!data) fail("not_found", 404);
    return json(await store("openReelPublication",data));
  }
  if (p[0] === "intelligence") return json(await intelligenceRoute(req, p, store));
  if (p[0] === "prototypes") return json(await prototypeRoute(req, p, store));
  if (p.length === 2 && p[0] === "references-chat" && uuid.test(p[1])) {
    if (method === "GET") return json(await store("readReferenceChat", { refId: p[1] }));
    if (method === "POST") {
      const turn = await body(req, z.object({ requestId: z.string().uuid(), message: z.string().trim().min(1).max(4000),
        analyze: z.boolean().default(false) }).strict());
      return json(await store("sendReferenceChat", { refId: p[1], ...turn }));
    }
  }
  if (p.length === 1 && p[0] === "catalog" && method === "GET") return json(await store("catalog"));
  if (method === "GET" && p.length === 2 && p[0] === "analytics" && slug.test(p[1])) return json(await store("formatAnalytics", {format: p[1]}));
  if (p.length === 1 && p[0] === "reel-folder" && (method === "GET" || method === "PATCH")) {
    let data;
    if (method === "PATCH") {
      const {url,revision} = await body(req,z.object({url:z.string().trim().max(2000), revision:z.number().int().nonnegative()}).strict());
      const source = driveSource(url);
      if (url && !source?.folder) fail("invalid_reel_folder",422);
      data = await store("saveReelFolder",{folder:source?.id ?? null, revision});
    } else data = await store("readReelFolder");
    return json({url:data.folder ? "https://drive.google.com/drive/folders/" + data.folder : "", revision:data.revision});
  }
  if (p.length === 2 && p[0] === "own-reels" && p[1] === "tags" && method === "GET")
    return json(await store("galleryTags"));
  if (p.length === 3 && p[0] === "own-reels" && method === "PATCH") {
    const [,kind,id] = p;
    if (kind === "draft" && slug.test(id) || kind === "published" && /^ig-ours-[A-Za-z0-9_-]{1,160}$/.test(id)) {
      const fields = await body(req,z.object({tags:z.array(z.string().trim().min(1).max(40)).max(16)}).strict());
      return json(await store("tagOwnReel",{kind,id,...fields}));
    }
  }
  if (p.length === 3 && p[0] === "own-reels" && method === "DELETE") {
    const [,kind,id] = p;
    if (kind === "draft" && slug.test(id) || kind === "published" && /^ig-ours-[A-Za-z0-9_-]{1,160}$/.test(id))
      return json(await store("removeOwnReel", {kind,id}));
  }
  if (p[0] !== "cards") fail("not_found", 404);
  if (p.length === 1) {
    if (method === "GET") return json(await store("cards", { format: new URL(req.url).searchParams.get("format") || "" }));
    if (method === "POST") return json(await store("create", await body(req, card.extend({
      id: z.string().regex(slug).optional(), format: z.string().regex(slug).default("custom-reels"),
    }))));
  }
  if (!slug.test(p[1] || "")) fail("not_found", 404);
  const cardId = p[1];
  if (p.length === 2) {
    if (method === "GET") return json(await store("card", { cardId }));
    if (method === "PATCH") return json(await store("update", { cardId, fields: await body(req, cardPatch) }));
  }
  if (p[2] === "story" && p.length === 3) {
    if (method === "GET") return json(await store("readStory", {cardId}));
    if (method === "POST") {
      const version = z.number().int().nonnegative();
      const requestId = z.string().uuid();
      const action = z.discriminatedUnion("action", [
        z.object({action:z.literal("generate"),requestId}).strict(),
        z.object({action:z.literal("approve"),version,requestId}).strict(),
        z.object({action:z.literal("edit"),version,script:z.string().trim().min(1).max(12000)}).strict(),
      ]);
      return json(await store("changeStory", {cardId,...await body(req,action,64*1024)}));
    }
  }
  if (p[2] === "shoot-plan.md" && p.length === 3 && method === "GET") {
    const doc = await store("readShootPlanMarkdown",{cardId});
    return new Response(String(doc.markdown), {headers:{...noStore, "Content-Type":"text/markdown; charset=utf-8",
      "Content-Disposition":"attachment; filename=script.md", "X-Content-Type-Options":"nosniff"}});
  }
  if (p[2] === "shoot-plan" && p.length === 3) {
    if (method === "GET") return json(await store("readShootPlan", {cardId, generated:new URL(req.url).searchParams.get("generated") === "1"}));
    if (method === "PUT") return json(await store("saveShootPlan", {cardId,...await body(req, shootPlan, 768*1024)}));
    if (method === "PATCH") return json(await store("checkShot", {cardId,...await body(req,
      z.object({shotId:z.string().uuid(),done:z.boolean()}).strict())}));
  }
  if (p[2] === "live-speech" && p.length === 4 && uuid.test(p[3]) && method === "POST") {
    const offset = Number(req.headers.get("X-Speech-Offset"));
    if (req.headers.get("Content-Type") !== "application/octet-stream" || !Number.isSafeInteger(offset) || offset < 0)
      fail("invalid_parameters",422);
    const key = [req.headers.get("X-Growth-CSRF"),cardId,p[3]].join(":");
    const audio = await chunkBody(req, 32000 * 10);
    return json(await liveSpeech(key,{audio,offset,final:req.headers.get("X-Speech-End")==="1"}));
  }
  if (p[2] === "dictation" && p.length === 4 && uuid.test(p[3])) {
    if (method === "GET") return json(await store("readDictation",{cardId,id:p[3]}));
    if (method === "POST") {
      const mime = req.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
      if (!mime || !["audio/webm","audio/mp4","audio/ogg","audio/wav","audio/x-wav"].includes(mime)) fail("invalid_media",415);
      const supersedes = req.headers.get("X-Dictation-Supersedes");
      if (supersedes && (!uuid.test(supersedes) || supersedes === p[3])) fail("invalid_parameters",422);
      return json(await store("sendDictation",{cardId,id:p[3],mime,preview:req.headers.get("X-Dictation-Preview") === "1",
        supersedes,bytes:await chunkBody(req,3*1024**2)}));
    }
  }
  if (p[2] === "edit-chat" && p.length === 3) {
    if (method === "GET") {
      const before = new URL(req.url).searchParams.get("before");
      if (before && !uuid.test(before)) fail("invalid_parameters",422);
      return json(await store("readEditChat", {cardId,before,publication:(await reelPublication({id:cardId}))?.publication}));
    }
    if (method === "POST") {
      const turn = await body(req, z.object({
        requestId: z.string().uuid(), message: z.string().trim().min(1).max(12000), intent: z.literal("render").optional(),
        assetId: z.string().uuid().optional(), referenceId: z.string().uuid().optional(), jobId: z.string().uuid().optional(),
        time: z.number().finite().nonnegative().optional(), activeSource: z.enum(["source","result"]).optional(),
      }).strict().refine(value => !(value.assetId && value.referenceId))
        .refine(value => value.intent === "render" || value.message.length <= 4000));
      return json(await store("sendEditChat", { cardId, ...turn, publication:(await reelPublication({id:cardId}))?.publication }));
    }
  }
  if (p[2] === "uploads" && p.length === 3 && method === "POST") return json(await store("upload", { cardId, ...await body(req, upload) }));
  if (p[2] === "reel-folder" && p.length === 3 && method === "POST") {
    const input = await body(req,z.object({requestId:z.string().uuid()}).strict());
    return json(await store("importDefaultReelFolder",{cardId,...input}));
  }
  if (p[2] === "drive-assets" && p.length === 3 && method === "POST") {
    const {url, ...input} = await body(req, driveInput);
    const source = driveSource(url);
    if (!source) fail("invalid_drive_source",422);
    return json(await store(source.folder ? "importDriveFolder" : "importDrive",{cardId,...input,sourceDriveId:source.id}));
  }
  const id = p[3];
  if (p[2] === "assets" && p.length === 4 && uuid.test(id) && method === "PATCH") {
    const changes = await body(req,z.object({role:z.enum(["music","voice"]),rights:z.string().trim().max(2000).optional()}).strict());
    return json(await store("setAudioRole",{cardId,id,...changes}));
  }
  if (p[2] === "uploads" && p.length === 4 && uuid.test(id)) {
    if (method === "GET") return json(await store("uploadStatus", { cardId, id }));
    if (method === "PATCH") {
      const offset = req.headers.get("Upload-Offset") || "";
      if (!/^\d{1,11}$/.test(offset)) fail("invalid_parameters", 422);
      return json(await store("append", { cardId, id, offset: Number(offset), bytes: await chunkBody(req) }));
    }
  }
  if (p[2] === "jobs" && method === "POST") {
    if (p.length === 3) return json(await store("job", { cardId, ...await body(req, job) }));
    if (p.length === 4 && uuid.test(id)) return json(await store("action", { cardId, id, ...await body(req, action) }));
  }
  if (["GET", "HEAD"].includes(method) && uuid.test(id || "")) {
    const isAsset = p[2] === "assets" && p.length === 4;
    const isArtifact = p[2] === "jobs" && p[4] === "artifacts" && p.length === 6 && fileLabel.safeParse(p[5]).success;
    if (isAsset || isArtifact) {
      if (new URL(req.url).searchParams.get("poster") === "1") {
        const frame = await store("galleryPoster", {cardId, id, name:isAsset ? null : p[5]});
        return new Response(method === "HEAD" ? null : new Uint8Array(Buffer.from(String(frame.jpeg),"base64")),
          {headers:{"Content-Type":"image/jpeg","Cache-Control":"private, max-age=3600","X-Content-Type-Options":"nosniff"}});
      }
      const info = await store("file", { cardId, id, name: isAsset ? null : p[5], download: new URL(req.url).searchParams.has("download") });
      return sendFile(req, info);
    }
  }
  fail("not_found", 404);
}

async function sendFile(req: Request, info: Record<string, unknown>) {
  const target = path.resolve(root(), String(info.relative));
  const base = await realpath(root());
  if (!target.startsWith(base + path.sep) || await realpath(target) !== target) fail("not_found", 404);
  const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let stream: ReadStream | undefined;
  try {
    const st = await file.stat();
    if (!st.isFile() || st.nlink !== 1 || await realpath("/proc/self/fd/" + file.fd) !== target) fail("not_found", 404);
    const size = st.size;
    let start = 0, end = size - 1;
    const range = req.headers.get("Range");
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match || !(match[1] || match[2])) return new Response(null, { status: 416, headers: { ...noStore, "Content-Range": "bytes */" + size } });
      if (match[1]) { start = Number(match[1]); end = match[2] ? Math.min(end, Number(match[2])) : end; }
      else start = Math.max(0, size - Number(match[2]));
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start < 0)
        return new Response(null, { status: 416, headers: { ...noStore, "Content-Range": "bytes */" + size } });
    }
    const mime = String(info.mime);
    const inline = (/^(video|audio)\/[a-z0-9.+-]+$/.test(mime) || ["image/png","image/jpeg"].includes(mime)) && !new URL(req.url).searchParams.has("download");
    const encoded = encodeURIComponent(String(info.name)).replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16));
    const headers: Record<string, string> = {
      ...noStore, "Content-Type": inline ? mime : "application/octet-stream", "Content-Length": String(end - start + 1),
      "Accept-Ranges": "bytes", "Cross-Origin-Resource-Policy": "same-origin", "Content-Security-Policy": "default-src 'none'; sandbox",
      "Content-Disposition": (inline ? "inline" : "attachment") + "; filename*=UTF-8''" + encoded,
    };
    if (range) headers["Content-Range"] = "bytes " + start + "-" + end + "/" + size;
    if (req.method !== "HEAD" && size) stream = file.createReadStream({ start, end, autoClose: true });
    return new Response(stream ? Readable.toWeb(stream) as ReadableStream : null, { status: range ? 206 : 200, headers });
  } finally { if (!stream) await file.close(); }
}

let scheduler: ReturnType<typeof setInterval> | undefined;
export function startProductionScheduler() {
  if (scheduler || !process.env.STUDIO_PRODUCTION_ROOT) return;
  let running = false;
  let nextPrototypeSweep = 0;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await store("pump");
      if (Date.now() >= nextPrototypeSweep) {
        nextPrototypeSweep = Date.now() + 5 * 60_000;
        await maintainPrototypes(store);
        nextPrototypeSweep = Date.now() + 60 * 60_000;
      }
    }
    catch { console.warn("Очередь Студии временно недоступна."); }
    finally { running = false; }
  };
  void tick();
  scheduler = setInterval(() => { void tick(); }, 10000);
  scheduler.unref();
}
