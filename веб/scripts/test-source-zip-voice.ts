import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { readSourceZip, transferZipSource } from "../components/studio/production/source-zip";
import { buildStoreZip } from "../lib/zip/store-zip";

test("extensionless Ogg recording survives ZIP import and existing upload positions are stable", async () => {
  const voice = await readFile("../shared/skills/reel-dialogue-transcription/fixtures/ru-studio-check.ogg");
  const bytes = buildStoreZip([
    {name: "voice_04-12-2026_02-11-51", data: voice},
    {name: "README", data: new TextEncoder().encode("instructions")},
    {name: "camera.MOV", data: new Uint8Array([1])},
  ]);
  await readSourceZip(new Blob([new Uint8Array(bytes)]), async sources => {
    assert.deepEqual(sources.map(s => s.name), ["camera.MOV", "voice_04-12-2026_02-11-51"]);
    assert.equal(sources[1]!.mime, "audio/ogg");
    const chunks: Buffer[] = [];
    await transferZipSource(sources[1]!, 0, 4096, new AbortController().signal, async chunk => {
      chunks.push(Buffer.from(chunk));
    });
    assert.deepEqual(Buffer.concat(chunks), voice);
  });
});
