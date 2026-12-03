import { getWorkspaceStore } from "./workspace-store";
let timer: ReturnType<typeof setInterval> | undefined;
let running = false;
/** Long-lived standalone VPS: data refresh only, never runs content agents or publishes. */
export function startEditorialScheduler() {
  if (timer) return;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const store = getWorkspaceStore();
      if (process.env.GROWTH_EDITORIAL_SYNC === "0") await store.refreshRuleSchedule();
      else await store.read();
    } catch { /* Persistent last-good/error is read by API; never reset runtime state. */ }
    finally { running = false; }
  };
  void tick(); timer = setInterval(() => { void tick(); }, 60000); timer.unref();
}
