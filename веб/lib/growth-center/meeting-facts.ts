export type Fact = {
  date:string; direction:string; title:string; attended:number; source:"owner"; reportedOn:string;
  newcomers?:number; cancellations?:number; registeredAttended?:number; activeRegistrations?:number;
};
const day = (s:unknown):s is string => typeof s==="string" && /^\d{4}-\d\d-\d\d$/.test(s)
  && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10)===s;
const count = (x:unknown):x is number => typeof x==="number" && Number.isSafeInteger(x) && x>=0 && x<=100000;
const optional = ["newcomers","cancellations","registeredAttended","activeRegistrations"] as const;

// Never pass unknown fields from the editorial branch to the client.
export function cleanFacts(input:unknown,today:string):Fact[] {
  if (!Array.isArray(input) || input.length>3000) throw Error("Invalid attendance feed");
  const ids=new Set<string>();
  return input.map(raw=>{
    const {date,direction,title,attended,source,reportedOn}=raw ?? {};
    const id=date+"|"+direction;
    if (!day(date) || !day(reportedOn) || date>reportedOn || reportedOn>today ||
        typeof direction!=="string" || !/^[a-z0-9_-]{1,80}$/.test(direction) ||
        typeof title!=="string" || !title.trim() || title.length>160 ||
        source!=="owner" || !count(attended) || ids.has(id)) throw Error("Invalid attendance fact");
    ids.add(id);
    const fact:Fact={date,direction,title,attended,source,reportedOn};
    for (const key of optional) if(raw[key]!=null) {
      if (!count(raw[key])) throw Error("Invalid attendance count");
      fact[key]=raw[key];
    }
    if ((fact.newcomers??0)>attended || (fact.registeredAttended??0)>attended ||
      (fact.registeredAttended??0)>(fact.activeRegistrations??Infinity)) throw Error("Conflicting attendance");
    return fact;
  });
}
export function mergeFacts(base:Fact[],updates:Fact[]) {
  const index=new Map<string,Fact>();
  for (const f of [...base,...updates]) {
    const key=f.date+"|"+f.direction;
    if ((index.get(key)?.reportedOn??"")<=f.reportedOn) index.set(key,f);
  }
  return [...index.values()].sort((a,b)=>b.date.localeCompare(a.date));
}
export function visitStats(f:Fact) {
  const n=f.registeredAttended, d=f.activeRegistrations;
  return {repeat:f.newcomers==null?null:f.attended-f.newcomers,
    conversion:n!=null && d!=null && d>0 && n<=d && n<=f.attended ? Math.round(n*1000/d)/10 : null};
}
