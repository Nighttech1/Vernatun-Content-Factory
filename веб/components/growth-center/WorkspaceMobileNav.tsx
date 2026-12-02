import { CalendarDays, ChartNoAxesColumnIncreasing, Clapperboard, ListChecks, Settings } from "lucide-react";
import Link from "next/link";
import styles from "./workspace.module.css";

const sections = [
  { href: "/studio", label: "Студия", Icon: Clapperboard },
  { href: "/plan", label: "План", Icon: ListChecks },
  { href: "/schedule", label: "Расписание", Icon: CalendarDays },
  { href: "/settings", label: "Настройки", Icon: Settings },
  { href: "/growth", label: "Ситуационный центр", shortLabel: "Ситцентр", Icon: ChartNoAxesColumnIncreasing },
];

export function WorkspaceMobileNav({ current }: { current: "/growth" | "/plan" | "/studio" | "/settings" }) {
  const compact = current === "/studio" || current === "/settings";
  return (
    <nav className={styles.mobileNav} aria-label="Разделы фабрики">
      {sections.map(({ href, label, shortLabel, Icon }) => (
        <Link key={href} href={href} aria-current={href === current ? "page" : undefined}>
          {compact && <Icon aria-hidden size={17} strokeWidth={1.7} />}
          {compact ? shortLabel ?? label : label}
        </Link>
      ))}
    </nav>
  );
}
