/** All plan dates are Moscow dates. A date-only release is due at the end of that day. */
export function releaseDeadline(date: string | null, time?: string): number | null {
  if (!date) return null;
  if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const instant = Date.parse(date + "T" + (time ? time + ":00.000" : "23:59:59.999") + "+03:00");
  return Number.isFinite(instant) ? instant : null;
}

export function releaseTiming(deadline: number | null, completedAt: string | undefined, now: number | null) {
  if (deadline === null) return completedAt ? "done-undated" : "pending";
  if (completedAt) return Date.parse(completedAt) <= deadline ? "on-time" : "late";
  return now !== null && now > deadline ? "overdue" : "pending";
}
