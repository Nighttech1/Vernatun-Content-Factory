"use client";

import { WorkspaceMobileNav } from "@/components/growth-center/WorkspaceMobileNav";
import { SidebarNavigation } from "./SidebarNavigation";
import { useSidebarWidth } from "@/lib/shell/sidebar-width";
import { usePathname } from "next/navigation";
import studioStyles from "../studio/mobile-studio.module.css";
import growthStyles from "@/components/marketing/growth-dashboard.module.css";


export function AppShell({ children }: { children: React.ReactNode }) {
  const { widthPx, setWidthPx, commitWidth } = useSidebarWidth();
  const pathname = usePathname();
  const isStudio = pathname === "/" || pathname === "/studio" || pathname.startsWith("/studio/");
  const workspaceSection = isStudio ? "/studio" : pathname === "/settings" ? "/settings" : null;
  const currentSection = workspaceSection || (pathname === "/growth/team" ? "/growth" : pathname === "/growth" || pathname === "/plan" ? pathname : null);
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
      {currentSection && <WorkspaceMobileNav current={currentSection} />}
      <div className={useMobileNav ? growthStyles.marketingContent : undefined} style={{ paddingLeft: widthPx }}>
        <main
          className="min-h-screen px-6 py-8 md:px-8"
        >

          {children}
        </main>
      </div>
    </div>
  );
}
