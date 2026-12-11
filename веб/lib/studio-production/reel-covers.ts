import thumbnails from "@/data/growth/reel-thumbnails.json";

// Gallery covers come from public posts only. Never forward credentials, accept
// arbitrary fetch URLs, or cache originals. Bound memory and concurrent downloads.
const limit = 2 * 1024 * 1024;
type Poster = { body: Uint8Array<ArrayBuffer>; type:string };
const cache = new Map<string, {expires:number; poster:Poster | null}>();
const pending = new Map<string, Promise<Poster | null>>();

async function readBytes(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw Error("Empty response");
  const chunks:Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw Error("Response too large");
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {result.set(chunk,offset);offset += chunk.length;}
  return result;
}

async function thumbnail(candidate:string, signal:AbortSignal):Promise<Poster | null> {
  const target = new URL(candidate);
  if (target.protocol !== "https:" || target.port || target.username || target.password ||
      !/\.(cdninstagram\.com|fbcdn\.net)$/.test(target.hostname)) return null;
  const result = await fetch(target,{signal, redirect:"error",cache:"no-store"});
  const type = result.headers.get("content-type")?.split(";")[0];
  if (!result.ok || !type || !["image/jpeg","image/webp","image/png"].includes(type)) {
    await result.body?.cancel();
    return null;
  }
  return {body:await readBytes(result),type};
}

async function fetchPoster(code:string) {
  const signal = AbortSignal.timeout(6500);
  const init = {signal,redirect:"manual",cache:"no-store"} as const;
  const response = await fetch("https://www.instagram.com/p/"+code+"/media/?size=l",init);
  const redirect = response.headers.get("location");
  if (response.ok && response.headers.get("content-type")?.split(";")[0] === "image/jpeg")
    return {body:await readBytes(response),type:"image/jpeg"};
  await response.body?.cancel();
  if (redirect) {
    const image = await thumbnail(redirect,signal).catch(() => null);
    if (image) return image;
  }
  // Some reels have no /media endpoint but still carry a public og:image.
  const page = await fetch("https://www.instagram.com/reel/"+code+"/",init);
  if (!page.ok) {await page.body?.cancel();return null;}
  const text = new TextDecoder().decode(await readBytes(page));
  const src = text.match(/<meta\s+property=["']og:image["']\s+content=["']([^"']+)["']/i)?.[1];
  return src ? thumbnail(src.replaceAll("&amp;","&"),signal) : null;
}

export async function reelCover(code:string) {
  const missing = () => new Response(null,{status:404,headers:{"Cache-Control":"private, no-store"}});
  if (!/^[A-Za-z0-9_-]{5,32}$/.test(code)) return missing();
  // Keep the current gallery usable even when Instagram declines requests from the VPS.
  // Only the requested thumbnail leaves this server via the Studio session.
  if (Object.hasOwn(thumbnails,code)) {
    const bytes = Buffer.from(thumbnails[code as keyof typeof thumbnails],"base64");
    return new Response(bytes, {headers:{"Content-Type":"image/webp","Cache-Control":"private, max-age=3600","X-Content-Type-Options":"nosniff"}});
  }
  const hit = cache.get(code);
  let poster = hit?.poster;
  if (!hit || hit.expires < Date.now()) {
    let task = pending.get(code);
    if (!task) {
      if (pending.size >= 8) return missing();
      task = fetchPoster(code).catch(()=>null).finally(()=>pending.delete(code));
      pending.set(code,task);
    }
    poster = await task;
    cache.set(code,{poster,expires:Date.now()+(poster ? 3600000 : 60000)});
    while (cache.size > 32) cache.delete(cache.keys().next().value!);
  }
  return poster ? new Response(poster.body,{headers:{"Content-Type":poster.type,"Cache-Control":"private, max-age=3600","X-Content-Type-Options":"nosniff"}}) : missing();
}
