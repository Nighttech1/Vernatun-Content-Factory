"use client";

import { useEffect, useState } from "react";
import type { GrowthAnalytics } from "@/lib/growth-center/analytics-model";

export function useGrowthAnalytics(month: string) {
  const [response, setResponse] = useState<GrowthAnalytics | null>(null);
  const [failedMonth, setFailedMonth] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let pending = false;

    async function refresh() {
      if (pending || document.visibilityState === "hidden") return;
      pending = true;
      try {
        const result = await fetch("/api/growth-workspace/analytics?month=" + encodeURIComponent(month), {
          cache: "no-store", signal: controller.signal,
        });
        if (!result.ok) throw new Error();
        const payload: GrowthAnalytics = await result.json();
        if (payload.month !== month) throw new Error();
        if (!controller.signal.aborted) {
          setResponse(payload);
          setFailedMonth(null);
        }
      } catch {
        if (!controller.signal.aborted) setFailedMonth(month);
      } finally {
        pending = false;
      }
    }

    void refresh();
    const timer = window.setInterval(refresh, 30000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [month, attempt]);

  return {
    data: response?.month === month ? response : null,
    error: failedMonth === month,
    retry: () => setAttempt(value => value + 1),
  };
}
