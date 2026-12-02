"use client";

import { useEffect, useMemo } from "react";
import { useStudioStore } from "@/lib/studio-store";
import { mergeStudioModules, type StudioModule } from "./modules";

export const noProductionModules: StudioModule[] = [];

export function useStudioCatalog(production: StudioModule[] = noProductionModules) {
  const custom = useStudioStore(state => state.customModules);
  const hydrate = useStudioStore(state => state.hydrateCustomModules);
  useEffect(() => { void hydrate(); }, [hydrate]);
  return useMemo(() => {
    const tiles = mergeStudioModules(custom);
    const known = new Set(tiles.map(tile => tile.id));
    tiles.push(...production.filter(tile => !known.has(tile.id)));
    return tiles.map(tile => tile.id === "custom-reels" ? {...tile, label: "Рилсы"} : tile)
      .sort((a,b) => Number(b.id === "custom-reels") - Number(a.id === "custom-reels"));
  }, [custom, production]);
}
