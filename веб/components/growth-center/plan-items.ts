import { isMeetingAnnouncement, releaseModuleId } from "@/lib/growth-center/release-format";
import { instagramPostKey } from "@/lib/growth-center/media-results";
import type { WorkspaceCard, WorkspaceStageId } from "@/lib/growth-center/workspace-model";
import { matchesPublication, type Reel } from "./PublishedReels";

export type PlanItem = {id:string; card?:WorkspaceCard; reel?:Reel};
export function planItems(active:WorkspaceCard[], reels:Reel[], stage:WorkspaceStageId|"all") {
  const items = new Map<string,PlanItem>();
  const posted = new Set<string>();
  const assigned = new Set<string>();
  for (const card of active) {
    if (isMeetingAnnouncement(card)) continue;
    const code=card.publication && instagramPostKey(card.publication.url);
    if (code && posted.has(code)) continue;
    if (code) posted.add(code);
    items.set(card.id,{id:card.id,card});
  }
  const candidates = [...items.values()].flatMap(({card})=>card && releaseModuleId(card)==="custom-reels"?[card]:[]);
  // Resolve the identity before filtering. Prefer a direct link, then a durable ID,
  // then a single editorial match. A similarly named draft may be a different cut.
  for (const reel of reels) {
    const key = reel.code || reel.analyticsId;
    if (assigned.has(key)) continue;
    assigned.add(key);
    const available = candidates.filter(c=>!items.get(c.id)?.reel);
    const linked = reel.code && available.find(c=>c.publication && instagramPostKey(c.publication.url)===reel.code);
    const exact = available.find(c=>c.id===reel.analyticsId || c.id===reel.code);
    const matches = available.filter(c=>!c.publication && matchesPublication(reel,c));
    const planned = matches.filter(c=>!c.studioDraft);
    const card = linked || exact || (planned.length===1 ? planned[0] : matches.length===1 ? matches[0] : undefined);
    const id = card?.id ?? reel.analyticsId;
    items.set(id,{id,card,reel});
  }
  return [...items.values()].filter(({card,reel})=>stage==="all" || (card?.stageIds.length ? card.stageIds.includes(stage) : reel && stage==="awareness"));
}
