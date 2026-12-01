import Link from "next/link";
import styles from "./workspace.module.css";

export function WorkspaceMobileNav({ current }: { current: "/growth" | "/plan" | "/studio" }) {
  return <nav className={styles.mobileNav} aria-label="Разделы фабрики">
    <Link href="/studio" aria-current={current === "/studio" ? "page" : undefined}>Студия</Link>
    <Link href="/plan" aria-current={current === "/plan" ? "page" : undefined}>План</Link>
    <Link href="/schedule">Расписание</Link>
    <Link href="/settings">Настройки</Link>
    <Link href="/growth" aria-current={current === "/growth" ? "page" : undefined}>Ситуационный центр</Link>
  </nav>;
}
