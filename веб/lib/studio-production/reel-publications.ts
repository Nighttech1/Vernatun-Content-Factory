import { createHash } from "node:crypto";
import { z } from "zod";
import { analyticsFormats } from "@/lib/growth-center/analytics-formats";
import { readConfirmedReels } from "@/lib/growth-center/analytics-store";
import { instagramPostKey } from "@/lib/growth-center/media-results";
import { measuredPublications } from "@/lib/growth-center/publication-register";

const counter = z.number().int().nonnegative().optional();
export const publishedReel = z.object({
  id:z.string().regex(/^[\w-]{1,170}$/), title:z.string().max(240).optional(),
  code:z.string().regex(/^[\w-]{1,64}$/).optional(),
  views:counter, likes:counter, shares:counter, comments:counter, saves:counter,
}).strict();

function externalId(id:string) {
  return "pub-" + createHash("sha256").update(JSON.stringify(["custom-reels",id])).digest("hex").slice(0,32);
}

// The dashboard may use a workspace ID while Studio uses the original shortcode.
// Prefer a linked production card; otherwise use the same durable ID as the dashboard.
export async function reelPublication(input:z.infer<typeof publishedReel>, opening=false) {
  const id = input.id;
  const registry = (await measuredPublications()).filter(post => post.moduleId === "custom-reels");
  const matches = (key:string) => key === id || (id.startsWith("pub-") && externalId(key) === id);
  const direct = registry.find(post => matches(post.id) || (post.code && matches(post.code)));
  const formats = await analyticsFormats().catch(() => null);
  const cards = formats?.snapshot.filter(c => formats.cards[c.id] === "custom-reels" && c.publication) ?? [];
  const linked = cards.find(c => matches(c.id));
  const key = direct?.code ?? (linked?.publication && instagramPostKey(linked.publication.url)) ?? input.code;
  const post = direct ?? (key ? registry.find(post => post.code === key) : undefined);
  const card = linked ?? (key ? cards.find(c => c.publication && instagramPostKey(c.publication.url) === key) : undefined);
  if (!post && !card && !opening) return;
  const originalId = card?.id ?? post?.id ?? id;
  const date = card?.publication?.publishedAt ?? post?.date;
  const known = post || card;
  const measured = date && (!post || originalId !== post.id) ? await readConfirmedReels({[originalId]: date}).then(r => r[originalId]).catch(() => undefined) : undefined;
  const metrics = known ? {
    views:post?.metrics.views ?? measured?.views ?? measured?.publicViews,
    likes:post?.metrics.likes ?? measured?.likes, comments:post?.metrics.comments ?? measured?.comments,
    shares:post?.metrics.shares ?? measured?.shares, saves:post?.metrics.saves ?? measured?.saves,
    measuredAt:post?.measuredAt ?? measured?.measuredAt,
  } : {
    views:input.views, likes:input.likes, comments:input.comments, shares:input.shares, saves:input.saves,
  };
  return {
    id:externalId(originalId),
    // A confirmed Reel can point at an existing draft before the workspace gets a publication URL.
    preferredId:card?.studioDraft ? card.id : post?.id,
    title:(post?.title || card?.title || input.title?.trim() || "Опубликованный рилс").slice(0,240),
    publication:{kind:"published", publishedAt:date, url:key ? `https://www.instagram.com/reel/${key}/` : undefined,
      metricSource:post?.metrics.views==null && measured?.views != null ? "Ситцентр" :
        post?.viewsSource==="public" || (!post?.viewsSource && measured?.publicViews!=null) ? "Instagram · публичные просмотры" :
        post?.viewsSource==="insights" ? "Instagram · Insights" : measured ? "Ситцентр" : known ? "Реестр Instagram" : "Карточка из ленты", ...metrics},
  };
}
