"use client";

import { useEffect, useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { motion, useReducedMotion } from "framer-motion";
import { currentMonth, displayMonth, moveMonth } from "./funnel-display";
import styles from "./dynamics.module.css";

export function MonthSelector({ month, onChange, disabled, latestMonth = currentMonth(), testId = "growth-period" }: {
  month: string; disabled: boolean; onChange: (m: string) => void; latestMonth?: string; testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const control = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const today = currentMonth();
  const monthLabel = displayMonth(month);

  useEffect(() => {
    if (!open) return;
    function outside(e: PointerEvent) {
      if (e.target instanceof Node && !control.current?.contains(e.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  function choose(value: string, restoreFocus = true) {
    if (!/^20\d{2}-(0[1-9]|1[012])$/.test(value) || value > latestMonth) return;
    onChange(value);
    setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  }

  return <div ref={control} className={styles.period} onKeyDown={event => {
    if (event.key === "Escape" && open) { setOpen(false); trigger.current?.focus(); }
  }}>
    <button type="button" aria-label="Предыдущий месяц" disabled={disabled || month <= "2000-01"} data-testid={testId + "-prev"} onClick={() => choose(moveMonth(month, -1), false)}><ChevronLeft size={17} /></button>
    <button ref={trigger} type="button" disabled={disabled} data-testid={testId + "-label"} aria-expanded={open} aria-label={monthLabel} className={styles.monthName} onClick={() => setOpen(!open)}>
      <CalendarDays size={16} aria-hidden />
      <span className={styles.fullMonth}>{monthLabel}</span>
      <span className={styles.compactMonth} aria-hidden>{displayMonth(month, "short")}</span>
    </button>
    <button type="button" aria-label="Следующий месяц" disabled={disabled || month >= latestMonth} data-testid={testId + "-next"} onClick={() => choose(moveMonth(month, 1), false)}><ChevronRight size={17} /></button>
    {open && <motion.div className={styles.picker} initial={reduce ? false : { opacity: 0, y: -3 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.14 }}>
      <label>Перейти к месяцу<input autoFocus type="month" data-testid={testId + "-input"} value={month}
        min="2000-01" max={latestMonth} onChange={event => choose(event.target.value)} /></label>
      <button type="button" onClick={() => choose(today)}>Текущий месяц</button>
    </motion.div>}
  </div>;
}
