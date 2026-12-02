import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Format } from "@/components/studio/production/client";
import type { StudioModule } from "@/components/studio/modules";

export async function displayFormats(): Promise<Format[]> {
  const root = process.env.STUDIO_REPO_ROOT || path.resolve("..");
  const data = JSON.parse(await readFile(path.join(root, "shared/studio-production/catalog.json"), "utf8")) as {formats: (Format & {workflow?: string})[]};
  const byId = new Map(data.formats.map(format => [format.id, format]));
  const resolved = data.formats.map(format => format.workflow ? {...byId.get(format.workflow), ...format} : format);
  // Only the fields needed to draw the workflow are sent to the browser.
  return resolved.map(({id, label, moduleIds, stages, fullMode, acceptsBackground}) => ({
    id, label, moduleIds, fullMode, acceptsBackground,
    stages: stages.map(({id,label,requires,outputs,approval,engine,availability,availabilityNote}) => ({id,label,requires,outputs,approval,engine,availability,availabilityNote})),
  }));
}

export function formatTile(format: Format): StudioModule {
  return {id: format.id, label: format.id === "custom-reels" ? "Custom Reels" : format.label,
    description: format.stages.slice(0, 3).map(stage => stage.label).join(" · "), badge: "", icon: ""};
}
