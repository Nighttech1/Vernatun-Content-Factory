import assert from "node:assert/strict";
import { STUDIO_MODULES, mergeStudioModules } from "../components/studio/modules";
import { MESH_PIPELINE_LABELS } from "../lib/mesh-roles";
import { displayFormats, formatTile } from "../lib/studio-production/display-catalog";
import { releaseFormatLabel, releaseModuleId } from "../lib/growth-center/release-format";

async function main() {
  const formats = (await displayFormats()).map(formatTile);
  const cases = [
    ["aesthetic-graphics", "Инфографика", "Полезные картинки & Инфографика", "Полезные картинки и инфографика"],
    ["cartoon-reels", "Мульт-рилс", "Мульт-Reels (2D сторителлинг)", "Мульт-Reels"],
    ["heygen-reels", "AI-аватар рилс", "HeyGen AI-Аватар Reels", "Reels с аватаром"],
    ["youtube", "Ютуб", "YouTube", "Видео для YouTube"],
  ] as const;

  for (const [id, name, ...oldNames] of cases) {
    const tile = formats.find(format => format.id === id);
    assert.ok(tile);
    assert.equal(tile.label, name);
    if (id !== "youtube") {
      assert.equal(STUDIO_MODULES.find(module => module.id === id)?.label, name);
      assert.equal(MESH_PIPELINE_LABELS[id], name);
    }
    for (const format of [name, id, ...oldNames]) {
      assert.equal(releaseModuleId({format}), id);
      assert.equal(releaseFormatLabel({format}), name);
      assert.equal(releaseFormatLabel({format, studioDraft: {moduleId: id}}), name);
    }
    // Hydrated custom tiles and core manifests take precedence over production fallback tiles.
    assert.equal(mergeStudioModules([{...tile, label: oldNames[0]}]).find(module => module.id === id)?.label, name);
  }
  assert.equal(releaseFormatLabel({format: "infographics"}), "Инфографика");
  assert.equal(releaseFormatLabel({format: "heygen-avatar"}), "AI-аватар рилс");
  assert.equal(releaseFormatLabel({format: "Старый выпуск", id: "V-261203-YTB-01"}), "Ютуб");
  assert.equal(releaseFormatLabel({format: "Карусель"}), "Карусель");
  assert.equal(formats.find(format => format.id === "youtube-shorts")?.label, "YouTube Shorts");
  console.log("PASS studio module labels, release formats and legacy cards");
}

void main();
