import {z} from "zod";
import {readWorkspaceJson} from "@/lib/growth-center/workspace-auth";
import {getWorkspaceStore, WorkspaceError} from "@/lib/growth-center/workspace-store";
import {instagramPostKey} from "@/lib/growth-center/media-results";
import {readMediaResults} from "@/lib/growth-center/media-results-server";
import {readWeekOldReelMeasurements} from "@/lib/growth-center/analytics-store";
import type {Measured,OutcomeRow,Outcomes,OutcomeMetric,Suggestion} from "./intelligence-outcome-model";

type Store = (op:string,params?:Record<string,unknown>)=>Promise<Record<string,unknown>>;
const sourceSchema=z.object({
  card:z.string(), reference:z.string(), original:z.string().nullable(), tags:z.array(z.string()), profiles:z.array(z.string()),
  versions:z.array(z.object({number:z.number().int().positive(),approved:z.string()})), links:z.record(z.string(),z.number().int().positive()),
});
const choice=z.object({card:z.string().min(1).max(120),shortcode:z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),version:z.number().int().positive()}).strict();

function referenceUrl(input:string|null) {
  if(!input)return null;
  try {
    const u=new URL(input);
    return u.protocol==="https:"&&!u.username&&!u.password&&!u.port&&/^(?:[a-z0-9-]+\.)*(?:instagram\.com|youtube\.com|youtu\.be|tiktok\.com)$/.test(u.hostname)?u.href:null;
  }catch{return null;}
}

function median(sorted:number[]) {
  const center=Math.floor(sorted.length/2);
  return sorted.length%2?sorted[center]:(sorted[center-1]+sorted[center])/2;
}

export function suggestReelProfiles(rows:OutcomeRow[], weekly:Record<string,Measured>):Suggestion[] {
  const ready=rows.filter(row=>row.version!==null && (weekly[row.shortcode]?.reach??0)>0);
  const groups=new Set(ready.flatMap(row=>[...row.tags,...row.profiles]));
  const metrics:OutcomeMetric[]=["sends","shares","reposts","saves","views","likes"];
  const recommendations:Suggestion[]=[];
  for(const group of groups) {
    for(const metric of metrics) {
      const inside:number[]=[], outside:number[]=[];
      for(const row of ready) {
        const m=weekly[row.shortcode], value=m[metric];
        if(typeof value!=="number" || !Number.isFinite(value) || value<0) continue;
        (row.tags.includes(group)||row.profiles.includes(group)?inside:outside).push(value*1000/m.reach!);
      }
      if(inside.length<5 || outside.length<5) continue;
      inside.sort((a,b)=>a-b);outside.sort((a,b)=>a-b);
      const otherRate=median(outside),rate=median(inside);
      // Require separation even below the group's median; a single high performer cannot trigger advice.
      const lowerQuartile=inside[Math.floor((inside.length-1)/4)];
      if(lowerQuartile<=otherRate || rate<otherRate*1.25) continue;
      recommendations.push({group,metric,sample:inside.length,baseline:outside.length,rate,otherRate});
      break;
    }
  }
  return recommendations;
}

export async function outcomeRoute(req:Request,store:Store):Promise<Outcomes> {
  if(req.method!=="GET"&&req.method!=="POST") throw new WorkspaceError("not_found",404);
  const [workspace,obs,db]=await Promise.all([getWorkspaceStore().read(),readMediaResults(),store("publishedStories")]);
  const stories=z.array(sourceSchema).parse(db.records);
  const publications=new Map<string,number>();
  for(const c of workspace.cards) {
    const key=c.publication&&instagramPostKey(c.publication.url);
    if(key) publications.set(key,(publications.get(key)??0)+1);
  }
  const cards=new Map(workspace.cards.map(card=>[card.id,card]));
  const rows:OutcomeRow[]=[];
  const conflicts=new Set<string>();
  for(const s of stories) {
    const c=cards.get(s.card), pub=c?.publication, key=pub&&instagramPostKey(pub.url);
    if(!c||!pub||!key) continue;
    if(publications.get(key)!==1){conflicts.add(key);continue;}
    const endOfPublicationDay=Date.parse(pub.publishedAt+"T23:59:59.999+03:00");
    const versions=s.versions.filter(v=>Date.parse(v.approved)<=endOfPublicationDay).map(v=>v.number);
    const record=Object.hasOwn(obs.records,key)?obs.records[key]:null;
    const latest=record && (!record.publishedDay || record.publishedDay===pub.publishedAt) ? record : null;
    const linked=Object.hasOwn(s.links,key)&&versions.includes(s.links[key])?s.links[key]:null;
    rows.push({card:c.id,title:c.title,shortcode:key,publishedAt:pub.publishedAt,url:pub.url,reference:s.reference,
      referenceUrl:referenceUrl(s.original),tags:s.tags,profiles:s.profiles,versions,version:linked,measurement:latest});
  }
  if(req.method==="POST") {
    const input=choice.safeParse(await readWorkspaceJson(req));
    if(!input.success)throw new WorkspaceError("invalid_parameters",422);
    const row=rows.find(r=>r.card===input.data.card&&r.shortcode===input.data.shortcode);
    if(!row||!row.versions.includes(input.data.version))throw new WorkspaceError("plan_conflict",409);
    await store("linkPublishedStory",{...input.data,cutoff:new Date(row.publishedAt+"T23:59:59.999+03:00").toISOString()});
    row.version=input.data.version;
  }
  const weekly=await readWeekOldReelMeasurements(Object.fromEntries(rows.filter(r=>r.version!==null).map(r=>[r.shortcode,r.publishedAt])));
  rows.sort((a,b)=>b.publishedAt.localeCompare(a.publishedAt)||a.title.localeCompare(b.title,"ru"));
  return {rows,recommendations:suggestReelProfiles(rows,weekly),conflicting:conflicts.size};
}
