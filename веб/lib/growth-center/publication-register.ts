import { z } from "zod";
import bundled from "@/data/growth/instagram-published.json";
import { EDITORIAL_SOURCE_URL } from "./editorial-source";

const counter = z.number().int().nonnegative().nullish();
const entry = z.object({
  title: z.string().trim().min(1).max(1000),
  format: z.string(),
  date: z.iso.date().nullable(),
  code: z.string().regex(/^[\w-]{1,64}$/).nullish(),
  analyticsId: z.string().regex(/^[\w-]{1,120}$/).nullish(),
  status: z.string(),
  snapshot: z.object({ videoPlayCount: counter, likesCount: counter, commentsCount: counter }).nullish(),
});
const register = z.object({asOf:z.iso.date(), posts:z.array(entry).max(5000)});
const formats = new Map([["REL","custom-reels"],["CAR","carousel-engine"],["PHOTO","aesthetic-graphics"]]);
let current = register.parse(bundled);
let nextCheck = 0;

async function refreshRegister() {
  const source = new URL("../instagram-published.json", EDITORIAL_SOURCE_URL);
  const result = await fetch(source, {cache:"no-store", redirect:"error", signal:AbortSignal.timeout(5000)});
  if (!result.ok) return;
  const update = register.parse(await result.json());
  if (update.asOf >= current.asOf) current = update;
}

export function publicationRegister() {
  if (process.env.GROWTH_EDITORIAL_SYNC === "0") return [];
  if (Date.now() >= nextCheck) {
    nextCheck = Date.now() + 60_000;
    void refreshRegister().catch(() => { /* Keep the last validated register while offline. */ });
  }
  return current.posts.flatMap(post => {
    const moduleId = formats.get(post.format);
    const id = post.analyticsId || post.code;
    if (!moduleId || !id || !post.date || post.status !== "published") return [];
    return [{id, moduleId, code:post.code ?? undefined, title:post.title, date:post.date, metrics:{
      views:post.snapshot?.videoPlayCount, likes:post.snapshot?.likesCount, comments:post.snapshot?.commentsCount,
    }}];
  });
}
