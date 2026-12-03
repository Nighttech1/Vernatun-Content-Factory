"use client";

import { motion, useReducedMotion } from "framer-motion";
import { WorkspaceMobileNav } from "@/components/growth-center/WorkspaceMobileNav";
import { NavPendingOverlay } from "./NavPendingOverlay";
import { SidebarNavigation } from "./SidebarNavigation";
import { useSidebarWidth } from "@/lib/shell/sidebar-width";
import { usePathname } from "next/navigation";
import studioStyles from "../studio/mobile-studio.module.css";
import growthStyles from "@/components/marketing/growth-dashboard.module.css";

const SPRING = { type: "spring" as const, damping: 25, stiffness: 300 };

export function AppShell({ children }: { children: React.ReactNode }) {
  const reduceMotion = useReducedMotion();
  const { widthPx, setWidthPx, commitWidth } = useSidebarWidth();
  const pathname = usePathname();
  const isStudio = pathname === "/studio" || pathname.startsWith("/studio/");
  const workspaceSection = isStudio ? "/studio" : pathname === "/settings" ? "/settings" : null;
  const currentSection = workspaceSection || (pathname === "/growth" || pathname === "/plan" ? pathname : null);
  const useMobileNav = currentSection || pathname === "/marketing";

  return (
    <div
      className={`${workspaceSection ? studioStyles.shell : ""} min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] ${useMobileNav ? growthStyles.marketingShell : ""}`}
      style={
        {
          "--cf-sidebar-width": `${widthPx}px`,
          "--sidebar-width": `${widthPx}px`,
        } as React.CSSProperties
      }
    >
      <SidebarNavigation
        widthPx={widthPx}
        onWidthDrag={(clientX) => setWidthPx(clientX, { debouncePersist: true })}
        onWidthCommit={commitWidth}
      />
      <NavPendingOverlay />
      {currentSection && <WorkspaceMobileNav current={currentSection} />}
      <div className={useMobileNav ? growthStyles.marketingContent : undefined} style={{ paddingLeft: widthPx }}>
        <motion.main
          className="min-h-screen px-6 py-8 md:px-8"
          initial={false}
          animate={{ opacity: 1, y: 0 }}
          transition={reduceMotion ? { duration: 0 } : SPRING}
        >

          {children}
        </motion.main>
      </div>
    </div>
  );
}
