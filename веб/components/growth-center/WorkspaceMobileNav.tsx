import { TrendingUp, Rocket, ClipboardList, Settings } from "lucide-react";
import Link from "next/link";
import styles from "./workspace-mobile-nav.module.css";

const sections = [
  { href: "/studio", label: "Студия", Icon: Rocket },
  { href: "/plan", label: "Контент-план", Icon: ClipboardList },
  { href: "/settings", label: "Настройки", Icon: Settings },
  { href: "/growth", label: "Ситуационный центр", shortLabel: "Ситцентр", Icon: TrendingUp },
];

export function WorkspaceMobileNav({ current }: { current: "/growth" | "/plan" | "/studio" | "/settings" }) {
  const compact = current === "/studio" || current === "/settings";
  return (
    <nav className={compact ? styles.studioNav : styles.nav} aria-label="Разделы фабрики">
      {sections.map(({ href, label, shortLabel, Icon }) => (
        <Link prefetch={false} key={href} href={href} aria-label={label} aria-current={href === current ? "page" : undefined}>
          <Icon aria-hidden size={18} strokeWidth={1.75} />
          {shortLabel ?? label}
        </Link>
      ))}
    </nav>
  );
}
