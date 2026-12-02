import assert from "node:assert/strict";
import { youtubeSnapshot, youtubeVideoId } from "../lib/growth-center/youtube-source";

const id = "ab_CD-ef123";
for (const url of ["https://m.youtube.com/watch?v=", "https://www.youtube.com/shorts/", "https://youtu.be/"]) {
  assert.equal(youtubeVideoId(url + id), id);
}
assert.equal(youtubeVideoId("https://www.youtube.com.example.org/shorts/" + id), null);
assert.equal(youtubeVideoId("https://youtu.be/playlist"), null);
const stamp = new Date("2026-12-02T12:00:00Z");
const video = { id, snippet:{publishedAt:"2026-11-30T23:00:00Z"}, statistics:{viewCount:"210", likeCount:"0"} };
const event = youtubeSnapshot(video, "studio-short", stamp);
assert.equal(event?.publishedDay, "2026-12-01");
assert.deepEqual(event?.metrics, {views:210, likes:0});
assert.equal(youtubeSnapshot({...video, statistics:{}}, "studio-short", stamp), null);
assert.equal(youtubeSnapshot({...video, snippet:{}}, "studio-short", stamp), null);
console.log("YouTube and Shorts publication metrics passed");
