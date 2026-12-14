import { teamPublications } from "./publication-register";
import { publicVibe } from "./vibe-public";

const account = "mosarmclub.vibe";
const modules = new Map([["REL","custom-reels"],["CAR","carousel-engine"],["PHOTO","aesthetic-graphics"]]);
export async function instagramTeam() {
  const {posts,status} = await teamPublications();
  const {followers,postCount,measuredAt} = publicVibe();
  const asOf = new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Moscow"}).format(new Date(measuredAt));
  return {account,asOf,followers,postCount,measuredAt,insightsStatus:status,
    posts:posts.flatMap(p=>{
      const moduleId=modules.get(p.format);
      if (!moduleId || !p.date || !p.code || p.status!=="published" || !p.accounts?.includes(account)) return [];
      const s=p.snapshot;
      return [{title:p.title.slice(0,240),code:p.code,date:p.date,moduleId,
        url:"https://www.instagram.com/"+account+"/"+(p.format==="REL"?"reel":"p")+"/"+p.code+"/",
        measuredAt:s?.at,measuredAtByField:s?.measuredAtByField,
        publicViews:s?.publicViews,plays:s?.videoPlayCount,likes:s?.likesCount,comments:s?.commentsCount,
        saves:s?.savesCount,shares:s?.sharesCount,reach:s?.reach,reposts:s?.repostsCount,sends:s?.sendsCount}];
    }).sort((a,b)=>b.date.localeCompare(a.date)).slice(0,12)};
}
export type TeamSummary = Awaited<ReturnType<typeof instagramTeam>>;
