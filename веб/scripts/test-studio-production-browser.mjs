/** Local acceptance runner. Build first with npm run build, then run this script from веб. */
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { appendFile, cp, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { startWorkspaceFixture } from "../../scripts/growth-workspace-qa-fixture.mjs";
import { acceptStudioProduction } from "./test-studio-production-browser-spec.mjs";

import { acceptReelLibrary } from "./test-reel-library-browser.mjs";
import { acceptMeetingRegistrations } from "./test-meeting-registrations-browser.mjs";
import { acceptMobileStudio } from "./test-studio-mobile-browser.mjs";

const web = fileURLToPath(new URL("..", import.meta.url));
const bundle = path.resolve(process.env.STUDIO_QA_BUNDLE || path.join(web, ".next", "standalone"));
const root = await mkdtemp(path.join(os.tmpdir(), "vernatun-studio-qa-"));
let tls, browser;
const children = [];

async function freePort() {
  const server = net.createServer();
  server.listen(0, "localhost");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function startServer(runtime, env) {
  const child = spawn(process.execPath, ["server.js"], { cwd: runtime, env, stdio: "ignore" });
  children.push(child);
  const upstream = "http://127.0.0.1:" + env.PORT;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw Error("Isolated server exited before startup");
    try { if ((await fetch(upstream + "/studio")).ok) return upstream; } catch { /* Starting. */ }
    await delay(200);
  }
  throw Error("Isolated server did not become ready");
}

try {
  const runtime = path.join(root, "bundle");
  await stat(path.join(bundle, "server.js"));
  const keep = file => !file.split(path.sep).includes(".env") && !path.basename(file).startsWith(".env.")
    && !file.startsWith(path.join(bundle, "data", "local") + path.sep);
  await cp(bundle, runtime, { recursive: true, filter: keep });
  const assetSource = path.basename(path.dirname(bundle)) === ".next" ? path.resolve(bundle, "../..") : web;
  for (const asset of ["public", ".next/static"]) {
    const dest = path.join(runtime, asset);
    try { await stat(dest); } catch { await cp(path.join(assetSource, asset), dest, { recursive: true }); }
  }
  await stat(path.join(runtime, "scripts", "studio-production-store.py"));
  const storage = path.join(root, "production");
  const home = path.join(root, "home");
  await mkdir(home, { mode: 0o700 });
  const apiPort = await freePort();
  let tlsPort = await freePort();
  while (tlsPort === apiPort) tlsPort = await freePort();
  const origin = "https://localhost:" + tlsPort;
  const upstream = "http://127.0.0.1:" + apiPort;
  const secret = randomBytes(48).toString("base64url");
  const auth = { GROWTH_ADMIN_SECRET: secret, GROWTH_ALLOWED_ORIGIN: origin, GROWTH_WORKSPACE_DATA_DIR: path.join(root, "auth") };
  const registrations = path.join(root, "meeting-registrations.json");
  const generatedAt = new Date().toISOString();
  const registrationMonth = new Intl.DateTimeFormat("sv-SE", {
    year: "numeric", month: "2-digit", timeZone: "Europe/Moscow",
  }).format(new Date(generatedAt));
  await writeFile(registrations, JSON.stringify({version: 1, generatedAt, rows: [
    {date: registrationMonth + "-08", direction: "conversation", title: "Разговорный клуб", registrations: 5, meetings: 2},
    {date: registrationMonth + "-08", direction: "dance", title: "Танцы", registrations: 2, meetings: 1},
    {date: registrationMonth + "-09", direction: "padel", title: "Падел", registrations: 0, meetings: 1},
  ]}));
  const env = {
    ...auth, STUDIO_ADMIN_SECRET: secret, STUDIO_ALLOWED_ORIGIN: origin, PATH: process.env.PATH, HOME: home, LANG: "C.UTF-8", NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1",
    STUDIO_PRODUCTION_ROOT: storage, STUDIO_REPO_ROOT: path.resolve(web, ".."), HOSTNAME: "127.0.0.1", PORT: String(apiPort),
    GROWTH_REGISTRATION_SNAPSHOT: registrations,
    GROWTH_WORKSPACE_SCHEDULER: "0", GROWTH_EDITORIAL_SYNC: "0",
  };
  await startServer(runtime, env);
  // The HTTPS fixture uses Secure cookies and routes to this child process only.
  Object.assign(process.env, auth, { QA_WORKSPACE_ORIGIN: origin, QA_WORKSPACE_UPSTREAM: upstream });
  delete process.env.GROWTH_GITHUB_TOKEN;
  tls = await startWorkspaceFixture();
  browser = await chromium.launch({ headless: true, args: ["--use-fake-device-for-media-stream","--use-fake-ui-for-media-stream"], executablePath: process.env.STUDIO_QA_CHROMIUM || undefined });
  const original = path.join(root, "контрольный-оригинал.mp4");
  execFileSync("ffmpeg", ["-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=240x426:rate=24",
    "-f", "lavfi", "-i", "sine=frequency=400:sample_rate=48000", "-t", "1", "-threads", "1",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", original], { timeout: 30000 });
  // A valid ISO BMFF free-space box makes the sample span several upload chunks.
  const padding = Buffer.alloc(2 * 1024 * 1024);
  padding.writeUInt32BE(padding.length); padding.write("free", 4);
  await appendFile(original, padding);
  const noOwnerOrigin = await startServer(runtime, {
    ...env, PORT: String(await freePort()), STUDIO_ADMIN_SECRET: "", GROWTH_ADMIN_SECRET: "",
    STUDIO_PRODUCTION_ROOT: path.join(root, "unconfigured"), GROWTH_WORKSPACE_DATA_DIR: path.join(root, "unconfigured-auth"),
  });
  const png = path.join(root, "контрольный-фон.png");
  execFileSync("ffmpeg", ["-nostdin","-loglevel","error","-f","lavfi","-i","color=c=blue:s=720x900","-frames:v","1","-threads","1",png]);
  const music = path.join(root, "контрольный-тон.wav");
  execFileSync("ffmpeg", ["-nostdin","-loglevel","error","-i",original,"-vn","-c:a","pcm_s16le",music]);
  const report = await acceptStudioProduction({ browser, origin, noOwnerOrigin, secret, original, png, music, storage });
  Object.assign(report.checks, await acceptReelLibrary({ browser, origin, secret, storage }));
  await tls.close();
  tls = null;
  const publicStorage = path.join(root, "public-production");
  const publicPort = await freePort();
  const eventSecret = randomBytes(40).toString("hex");
  const mediaSecret = randomBytes(40).toString("hex");
  const publicUpstream = await startServer(runtime, {
    ...env, PORT: String(publicPort), STUDIO_PRODUCTION_ROOT: publicStorage, GROWTH_SITE_EVENT_SECRET:eventSecret,
    GROWTH_INSTAGRAM_EVENT_SECRET:mediaSecret,
    GROWTH_WORKSPACE_DATA_DIR: path.join(root, "public-auth"), VERNATUN_PUBLIC_DEVELOPMENT: "1",
  });
  process.env.QA_WORKSPACE_UPSTREAM = publicUpstream;
  tls = await startWorkspaceFixture();
  await acceptReelLibrary({browser, origin, storage:publicStorage, publicDevelopment:true});
  report.checks.passwordlessStudioEditing = true;
  Object.assign(report.checks, await acceptMeetingRegistrations({browser, origin, secret}));
  // Headless Chromium distributions vary in their H.264 decoder support.
  // VP9 lets every runner exercise the native media controls with a real video.
  const preview = path.join(root, "монтажный-исходник.webm");
  execFileSync("ffmpeg", ["-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=160x284:rate=20",
    "-t", "2", "-threads", "1", "-c:v", "libvpx-vp9", preview], {timeout: 30_000});
  Object.assign(report.checks, await acceptMobileStudio({browser, origin, original: preview, storage:publicStorage, eventSecret, mediaSecret}));
  assert(Object.values(report.checks).every(Boolean));
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
} finally {
  await browser?.close();
  await tls?.close();
  for (const child of children) {
    if (child.exitCode !== null) continue;
    const closed = once(child, "close");
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    timer.unref(); await closed; clearTimeout(timer);
  }
  await rm(root, { recursive: true, force: true });
}
