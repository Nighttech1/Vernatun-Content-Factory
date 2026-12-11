import {strict as assert} from "node:assert";
import {existsSync} from "node:fs";
import seed from "../data/growth/team-journal.json";
import {journalSchema, teamJournal} from "../lib/growth-center/team-journal";

process.env.GROWTH_EDITORIAL_SYNC = "0";
const journal = journalSchema.parse(seed);
for (const row of journal.entries) {
  if (row.source) assert.ok(existsSync("../" + row.source), row.source);
  for (const moduleId of row.modules) {
    const visible = teamJournal(row.date.slice(0,7), moduleId);
    assert.ok(visible.some(entry => entry.title === row.title && entry.date === row.date));
    assert.ok(visible.every((entry,i) => !i || entry.date <= visible[i-1].date));
  }
}
const reel = teamJournal("2026-12","custom-reels");
assert.ok(reel.some(row => row.kind === "skill"));
assert.ok(!teamJournal("2026-12","all").some(row => reel.some(item => item.title === row.title)));
assert.ok(!teamJournal("2026-11","custom-reels").some(row => row.date.startsWith("2026-12")));
assert.deepEqual(teamJournal("2000-01","all"), []);
for (const invalid of [{modules:["all","custom-reels"]},{source:"../../private.md"},{date:"2026-02-30"}]) {
  assert.equal(journalSchema.safeParse({revision:2,entries:[{...journal.entries[0],...invalid}]}).success,false);
}
console.log("Team journal: sources, scope, periods, ordering and validation passed");
