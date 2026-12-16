"use client";

import { useState } from "react";
import { usePathname } from "next/navigation";
import { ClipboardList, Rocket, Settings, TrendingUp } from "lucide-react";
import {
  MenuVertical,
  type MenuVerticalItem,
} from "@/components/ui/menu-vertical";
import { SidebarResizeHandle } from "@/components/ui/sidebar-resize-handle";
import { useSessionStore } from "@/lib/session-store";
import { DEFAULT_SIDEBAR_WIDTH } from "@/lib/shell/sidebar-width";

type NavItem = {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  /** Visible to ADMIN and OWNER (both session roles). */
  adminOrOwner?: boolean;
  testId?: string;
};

const NAV_ITEMS: NavItem[] = [
  { href: "/studio", label: "Студия", icon: Rocket, testId: "nav-studio" },
  { href: "/plan", label: "Контент-план", icon: ClipboardList, testId: "nav-plan" },
  {
    href: "/settings",
    label: "Настройки",
    icon: Settings,
    adminOrOwner: true,
    testId: "nav-settings",
  },
  { href: "/growth", label: "Ситуационный центр", icon: TrendingUp, testId: "nav-growth" },
];


type SidebarNavigationProps = {
  widthPx?: number;
  onWidthDrag?: (clientX: number) => void;
  onWidthCommit?: () => void;
};

export function SidebarNavigation({
  widthPx = DEFAULT_SIDEBAR_WIDTH,
  onWidthDrag,
  onWidthCommit,
}: SidebarNavigationProps) {
  const pathname = usePathname();
  const role = useSessionStore((s) => s.role);
  const [dragging, setDragging] = useState(false);

  const items = NAV_ITEMS.filter((item) => {
    if (item.adminOrOwner) return role === "OWNER" || role === "ADMIN";
    return true;
  });

  const menuItems: MenuVerticalItem[] = items.map((item) => {
    const active =
      item.href === "/studio"
        ? pathname === "/" || pathname.startsWith("/studio")
        : pathname === item.href || pathname.startsWith(`${item.href}/`);
    return {
      href: item.href,
      label: item.label,
      icon: item.icon,
      testId: item.testId,
      active,
    };
  });

  const finishDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    setDragging(false);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* already released */
    }
    document.body.style.removeProperty("cursor");
    document.body.style.removeProperty("user-select");
    onWidthCommit?.();
  };

  return (
    <aside
      className="fixed left-0 top-0 z-40 flex h-screen flex-col border-r border-[var(--border-glass)] bg-[var(--bg-elevated)]"
      style={{ width: widthPx }}
      aria-label="Главная навигация"
    >
      {/* C-133/C-130: brand markup identical SSR+CSR; testid always present */}
      <div
        data-testid="nav-brand"
        className="flex flex-row items-center gap-3 border-b border-[var(--border-glass)] px-5 py-5"
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- static brand PNG asset */}
        <img
          src={clubEmblem}
          loading="eager"
          alt=""
          width={36}
          height={36}
          aria-hidden
          className="h-9 w-9 shrink-0 rounded-full object-cover ring-1 ring-[color-mix(in_srgb,var(--accent-gold)_35%,transparent)]"
        />
        <div className="flex min-w-0 flex-col">
          <span className="truncate font-[family-name:var(--font-ui)] text-sm font-semibold tracking-wide text-[var(--text-primary)]">
            VERNATUN
          </span>
          <span className="truncate font-[family-name:var(--font-ui)] text-[10px] uppercase tracking-[0.14em] text-[var(--text-muted)]">
            ARMENIAN CLUB
          </span>
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-1 overflow-y-auto px-3 py-4">
        <nav className="flex flex-col">
          <MenuVertical items={menuItems} />
        </nav>
      </div>

      <SidebarResizeHandle
        dragging={dragging}
        onPointerDown={(event) => {
          event.preventDefault();
          setDragging(true);
          event.currentTarget.setPointerCapture(event.pointerId);
          document.body.style.cursor = "col-resize";
          document.body.style.userSelect = "none";
          onWidthDrag?.(event.clientX);
        }}
        onPointerMove={(event) => {
          if (!dragging && !event.currentTarget.hasPointerCapture(event.pointerId)) {
            return;
          }
          onWidthDrag?.(event.clientX);
        }}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
      />
    </aside>
  );
}

// Official @mosarmclub.vibe avatar, 16 December 2026. No dependency on Instagram CDN.
const clubEmblem = "data:image/jpeg;base64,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";
