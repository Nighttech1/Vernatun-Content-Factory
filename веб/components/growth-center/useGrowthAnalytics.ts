"use client";

import { useEffect, useState } from "react";
import type { GrowthAnalytics } from "@/lib/growth-center/analytics-model";

export function useGrowthAnalytics(month: string, moduleId = "all") {
  const [response, setResponse] = useState<GrowthAnalytics | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const key = month + "/" + moduleId;
  useEffect(() => {
    const controller = new AbortController();
    let pending = false;

    async function refresh() {
      if (pending || document.visibilityState === "hidden") return;
      pending = true;
      try {
        const result = await fetch("/api/growth-workspace/analytics?" + new URLSearchParams({month,module:moduleId}), {
          cache: "no-store", signal: controller.signal,
        });
        if (!result.ok) throw new Error();
        const payload: GrowthAnalytics = await result.json();
        if (payload.month !== month || (payload.module || "all") !== moduleId) throw new Error();
        if (!controller.signal.aborted) {
          setResponse(payload);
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
    data: response?.month === month && (response.module || "all") === moduleId ? response : null,
    error: failedKey === key,
    retry: () => setAttempt(value => value + 1),
  };
}
