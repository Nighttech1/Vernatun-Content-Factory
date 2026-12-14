"use client";

import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import styles from "./studio-catalog.module.css";
import {
  type StudioModule,
  studioModuleHref,
} from "@/components/studio/modules";
import { useStudioStore } from "@/lib/studio-store";
import { useStudioCatalog } from "./useStudioCatalog";
import { StudioModuleIcon } from "./StudioModuleIcon";

export function ModuleSelectorGrid({productionModules = []}: {productionModules?: StudioModule[]}) {
  const selectedModuleId = useStudioStore((s) => s.selectedModuleId);
  const setSelectedModuleId = useStudioStore((s) => s.setSelectedModuleId);
  const tiles = useStudioCatalog(productionModules);

  return (
    <section className="flex flex-col gap-4" aria-labelledby="module-grid-heading">
      <div className="flex flex-col gap-1">
        <h2
          id="module-grid-heading"
          className="text-xl font-semibold tracking-tight text-[var(--text-primary)]"
        >
          Каналы рендера
        </h2>
      </div>

      <div className={styles.grid}>
        {tiles.map((mod) => {
          const selected = selectedModuleId === mod.id;
          const href = studioModuleHref(mod.id);

          return (
            <div key={mod.id} className="h-full">
              <Link
                href={href}
                prefetch={false}
                data-testid="module-card"
                data-module-id={mod.id}
                aria-current={selected ? "page" : undefined}
                onClick={() => setSelectedModuleId(mod.id)}
                className={styles.tile}
              >
                <span className={styles.icon}><StudioModuleIcon moduleId={mod.id} icon={mod.icon} size={23} strokeWidth={1.6} /></span>
                <span className={styles.copy}>
                  <strong>{mod.label}</strong>
                  <span>{mod.description}</span>
                </span>
                <ArrowUpRight className={styles.arrow} aria-hidden size={18} />
              </Link>
            </div>
          );
        })}
      </div>
    </section>
  );
}
