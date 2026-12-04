"use client";

import { useEffect, useState } from "react";
import type { GrowthAnalytics } from "@/lib/growth-center/analytics-model";

export function useGrowthAnalytics(month: string | undefined, moduleId: string, initialReport: GrowthAnalytics | null) {
  const key = (month || "latest") + "/" + moduleId;
  const [response, setResponse] = useState({ key, data: initialReport });
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let pending = false;

    async function refresh() {
      if (pending || document.visibilityState === "hidden") return;
      pending = true;
      try {
        const params = new URLSearchParams({module:moduleId});
        if (month) params.set("month", month); else params.set("period", "latest");
        const result = await fetch("/api/growth-workspace/analytics?" + params, {
          cache: "no-store", signal: controller.signal,
        });
        if (!result.ok) throw new Error();
        const payload: GrowthAnalytics = await result.json();
        if ((month && payload.month !== month) || (payload.module || "all") !== moduleId) throw new Error();
        if (!controller.signal.aborted) {
          setResponse({key, data:payload});
          setFailedKey(null);
        }
      } catch {
        if (!controller.signal.aborted) setFailedKey(key);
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
  }, [month, moduleId, key, attempt]);

  return {
    data: response.key === key ? response.data : null,
    error: failedKey === key,
    retry: () => setAttempt(value => value + 1),
  };
}
