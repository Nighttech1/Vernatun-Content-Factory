import { publicVibe } from "@/lib/growth-center/vibe-public";
import { readAuthConfig } from "@/lib/growth-center/workspace-auth";
import register from "@/data/growth/instagram-published.json";
import covers from "@/data/growth/reel-thumbnails.json";
import type { Reel } from "@/components/growth-center/PublishedReels";

// The first gallery paint uses the public account snapshot only. Never read
// the worker queue, owner statistics, drafts or third-party feeds in this path.
export type PublicPreview = {items:Reel[]; posters:Record<string,string>};
export function publicReelPreview():PublicPreview|undefined {
  if (process.env.VERNATUN_PUBLIC_DEVELOPMENT!=="1" || process.env.GROWTH_EDITORIAL_SYNC==="0" ||
      !readAuthConfig().configured) return;
  const feed=publicVibe();
  const posters:Record<string,string>={};
  const items=feed.posts.filter(p=>p.moduleId==="custom-reels")
    .sort((a,b)=>b.date.localeCompare(a.date)).slice(0,4).map((p,i)=>{
      const entry=register.posts.find(row=>row.status==="published" && row.format==="REL" &&
        row.code===p.code && row.accounts?.includes("mosarmclub.vibe"));
      // Only the two visible, already published club posters. Bound the response size.
      if (entry && i<2 && Object.hasOwn(covers,p.code)) {
        const webp=covers[p.code as keyof typeof covers];
        if (webp.length<=45000) posters[p.code]="data:image/webp;base64,"+webp;
      }
      return {analyticsId:entry?.analyticsId || p.code,code:p.code,title:entry?.title || p.title,
        aliases:[],date:p.date,url:"https://www.instagram.com/mosarmclub.vibe/reel/"+p.code+"/",
        views:p.views ?? undefined,likes:p.likes ?? undefined,comments:p.comments ?? undefined,
        measuredAt:p.measuredAt ?? feed.measuredAt};
    });
  return {items,posters};
}
