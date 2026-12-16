import assert from "node:assert/strict";
import { parseVibe, publicViews, publicVibe } from "../lib/growth-center/vibe-public";
import { viewsInfo, backupFeed, combinePublications } from "../lib/growth-center/publication-register";
import { instagramTeam } from "../lib/growth-center/instagram-team";
const html=(data:unknown)=>JSON.stringify({contextJSON:JSON.stringify(data)});
const post={shortcode:"A123",taken_at_timestamp:1797100000,__typename:"GraphVideo",edge_liked_by:{count:0},video_view_count:42};
const at="2026-12-14T20:03:02.000Z";
const context={username:"mosarmclub.vibe",graphql_media:[{shortcode_media:post}]};
assert.throws(()=>parseVibe(html({context:{...context,username:"mosarmclub"}}),at));
const feed=parseVibe(html({context}),at);
assert.equal(feed.posts[0].likes,0);
assert.equal(feed.posts[0].comments,null);
const reel=html({gql_data:{shortcode_media:post}});
assert.equal(publicViews(reel,"A123"),42);
assert.equal(publicViews(reel,"B123"),null);
const late="2026-12-15T09:32:04.000Z";
const updated=backupFeed({
  asOf:"2026-12-15",vibeProfile:{account:"mosarmclub.vibe",measuredAt:late,followers:65,postCount:1},
  posts:[{code:"NewUpload",title:"Новый ролик",date:"2026-12-15",status:"published",format:"REL",accounts:["mosarmclub.vibe"],
    snapshot:{at:late,publicViews:0,likesCount:1,commentsCount:0,videoPlayCount:123,
      measuredAtByField:{publicViews:late,likesCount:late,commentsCount:late,videoPlayCount:at}}}]
});
assert(updated);
assert.equal(updated.followers,65);
assert.equal(updated.posts[0].views,0);
assert.equal(combinePublications([],updated)[0].code,"NewUpload");
const publicFirst=viewsInfo({publicViews:0,videoPlayCount:123,measuredAtByField:{publicViews:late,videoPlayCount:at}});
assert.equal(publicFirst.viewsSource,"public");
assert.equal(publicFirst.viewsMeasuredAt,late);
assert.equal(viewsInfo({publicViews:456,videoPlayCount:123,measuredAtByField:{publicViews:at,videoPlayCount:late}}).viewsSource,"insights");
process.env.GROWTH_EDITORIAL_SYNC="0";
instagramTeam().then(summary=>{
  assert.equal(summary.account,"mosarmclub.vibe");
  assert.equal(new Set(summary.posts.map(p=>p.code)).size,summary.posts.length);
  assert(summary.posts.every(p=>p.url.startsWith("https://www.instagram.com/mosarmclub.vibe/")));
  const latest=publicVibe().posts.find(post=>post.moduleId==="custom-reels" && post.views!=null);
  assert(latest);
  assert(summary.posts.some(p=>p.code===latest.code && p.publicViews===latest.views));
  console.log("Instagram team summary OK");
});
