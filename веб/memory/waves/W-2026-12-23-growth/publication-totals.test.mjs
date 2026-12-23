import assert from "node:assert/strict";
import test from "node:test";
import { moscowDay, publicationTotal, metricValue } from "../../../components/growth-center/funnel-display.ts";

const today="2026-12-23", now=today+"T07:16:00Z", old="2026-12-09T06:02:00Z";
const row=(views,viewsMeasuredAt,viewsRounded=false)=>({metrics:{views},viewsMeasuredAt,viewsRounded});
test("December total and today's coverage remain separate, rounded values marked",()=>{
  const rows=[row(3148,now),row(125000,now,true),row(2752,now),row(1719,old)];
  assert.deepEqual(publicationTotal(rows,"views",today),{
    value:132619, freshValue:130900, known:4, total:4, fresh:3, dated:4,
    oldest:"2026-12-09", latest:today, rounded:true, freshRounded:true,
  });
});
test("real zero, missing counter, stale value, unverified timestamp",()=>{
  const rows=[row(0,now),row(null,now),row(15,old,true),row(5,"broken"),row(80,"2026-12-25T07:16:00Z")];
  const result=publicationTotal(rows,"views",today);
  assert.equal(result.known,3);
  assert.equal(result.dated,2);
  assert.equal(result.freshValue,0);
  assert.equal(result.freshRounded,false);
  assert.equal(result.value,20);
  assert.equal(publicationTotal(rows,"likes",today).value,null);
});
test("new likes cannot update an older views snapshot",()=>{
  const rows=[{measuredAt:now,metrics:{likes:4,views:77},metricDates:{likes:now,views:old}}];
  assert.equal(publicationTotal(rows,"views",today).freshValue,null);
  assert.equal(publicationTotal(rows,"likes",today).freshValue,4);
});
test("never average participants or sum average watch durations",()=>{
  const rows=[{counts:{registration:7},metrics:{averageWatchSeconds:12}},{counts:{registration:3},metrics:{averageWatchSeconds:16}}];
  assert.equal(publicationTotal(rows,"registration",today),null);
  assert.equal(metricValue({counts:{registration:8}},"registration"),8);
  assert.equal(publicationTotal(rows,"averageWatchSeconds",today).value,14);
});
test("Moscow date boundary",()=>{
  assert.equal(moscowDay(Date.parse("2026-12-22T21:00:00Z")),today);
  assert.equal(moscowDay(Date.parse("2026-12-22T20:59:59Z")),"2026-12-22");
});
