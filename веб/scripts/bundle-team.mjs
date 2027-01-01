// Run from веб as part of reviewing a team.json change. This produces a
// standalone build asset, never an independently maintained member list.
import { readFile, writeFile } from 'node:fs/promises'
const team = JSON.parse(await readFile('../projects/vernatun/departments/team.json','utf8'))
const paths = new Set([team.rules,...team.members.flatMap(member=>[member.profile,...member.skills])])
for (const file of paths) {
  if (!/^(?:shared\/skills|projects\/vernatun\/(?:\.claude\/agents|departments))\/[\w/-]+\.md$/.test(file) ||
      !(await readFile('../'+file)).length) throw Error('Invalid team document')
}
await writeFile('data/growth/team.generated.json',JSON.stringify(team)+'\n')
