"use client";

import Link from "next/link";
import { useEffect } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { ArrowUpRight, Clapperboard, FileText, Film, Image as ImageIcon, Layers, LayoutGrid, Send, Video } from "lucide-react";
import styles from "./studio-catalog.module.css";
import {
  type StudioModule,
  mergeStudioModules,
  studioModuleHref,
} from "@/components/studio/modules";
import { useStudioStore } from "@/lib/studio-store";

const formatIcons = { Clapperboard, FileText, Image: ImageIcon, Layers, Send, Video };

const STAGGER = 0.08;
const SPRING = { type: "spring" as const, damping: 28, stiffness: 280 };

export function ModuleSelectorGrid({productionModules = []}: {productionModules?: StudioModule[]}) {
  const reduceMotion = useReducedMotion();
  const selectedModuleId = useStudioStore((s) => s.selectedModuleId);
  const setSelectedModuleId = useStudioStore((s) => s.setSelectedModuleId);
  const customModules = useStudioStore((s) => s.customModules);
  const hydrateCustomModules = useStudioStore((s) => s.hydrateCustomModules);

  useEffect(() => {
    void hydrateCustomModules();
  }, [hydrateCustomModules]);

  const tiles = mergeStudioModules(customModules);
  const known = new Set(tiles.map(tile => tile.id));
  tiles.push(...productionModules.filter(tile => !known.has(tile.id)));

  tiles.sort((a, b) => Number(b.id === "custom-reels") - Number(a.id === "custom-reels"));

  const gridVariants = {
    hidden: {},
    show: {
      transition: {
        staggerChildren: reduceMotion ? 0 : STAGGER,
      },
    },
  };

  const cardVariants = {
    hidden: reduceMotion
      ? { opacity: 1, y: 0, scale: 1 }
      : { opacity: 0, y: 10, scale: 0.96 },
    show: {
      opacity: 1,
      y: 0,
      scale: 1,
      transition: reduceMotion ? { duration: 0 } : SPRING,
    },
  };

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

      <motion.div
        className={styles.grid}
        variants={gridVariants}
        initial="hidden"
        animate="show"
      >
        {tiles.map((mod) => {
          const selected = selectedModuleId === mod.id;
          const href = studioModuleHref(mod.id);

          const Icon = mod.id === "custom-reels" ? Film : formatIcons[mod.icon as keyof typeof formatIcons] ?? LayoutGrid;

          return (
            <motion.div key={mod.id} variants={cardVariants} className="h-full">
              <Link
                href={href}
                data-testid="module-card"
                data-module-id={mod.id}
                aria-current={selected ? "page" : undefined}
                onClick={() => setSelectedModuleId(mod.id)}
                className={styles.tile}
              >
                <span className={styles.icon}><Icon aria-hidden size={23} strokeWidth={1.6} /></span>
                <span className={styles.copy}>
                  <strong>{mod.id === "custom-reels" ? "Рилсы" : mod.label}</strong>
                  <span>{mod.description}</span>
                </span>
                <ArrowUpRight className={styles.arrow} aria-hidden size={18} />
              </Link>
            </motion.div>
          );
        })}
      </motion.div>
    </section>
  );
}
