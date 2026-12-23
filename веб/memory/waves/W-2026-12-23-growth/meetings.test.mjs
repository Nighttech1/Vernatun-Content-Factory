import test from "node:test";
import assert from "node:assert/strict";
import {cleanFacts,mergeFacts,visitStats} from "../../../lib/growth-center/meeting-facts.ts";
const date="2026-12-22", tomorrow="2026-12-23";
const f={date,direction:"conversation",title:"Встреча",attended:12,newcomers:1,source:"owner",reportedOn:date};
test("guests are not the numerator",()=>{
  assert.deepEqual(visitStats(f),{repeat:11,conversion:null});
  assert.equal(visitStats({...f,activeRegistrations:7,registeredAttended:6}).conversion,85.7);
  assert.equal(visitStats({...f,activeRegistrations:0,registeredAttended:0}).conversion,null);
  assert.equal(visitStats({...f,activeRegistrations:7,registeredAttended:0}).conversion,0);
});
test("calendar and input bounds",()=>{
  for(const change of [{date:"2026-02-31"},{reportedOn:tomorrow},{newcomers:13},{newcomers:-1},{attended:3.5},{activeRegistrations:7,registeredAttended:8}])
    assert.throws(()=>cleanFacts([{...f,...change}],date));
  assert.throws(()=>cleanFacts([f,f],date));
  assert.deepEqual(cleanFacts([{...f,extra:"ignored"}],date),[f]);
});
test("a stale update cannot roll back a confirmed meeting, distinct directions survive",()=>{
  const updated={...f,reportedOn:tomorrow,attended:13};
  assert.deepEqual(mergeFacts([updated],[f,{...f,direction:"sport"}]),[updated,{...f,direction:"sport"}]);
});
