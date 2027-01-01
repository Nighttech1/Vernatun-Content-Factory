import { runTeam, startAgentDay } from "./team-runner";
import { moscowDay } from "./team-work";
import { readRegistrationMonth } from "./meeting-registrations-server";
import { teamRegister } from "./publication-register";
import { teamPlan } from "./team-plan";
import { getWorkspaceStore, workspaceView } from "./workspace-store";
let timer: ReturnType<typeof setInterval> | undefined;
let running = false;
/** Refresh, internal checks and explicitly enabled private drafts. Never publish. */
export function startEditorialScheduler() {
  if (timer) return;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const store = getWorkspaceStore();
      if (process.env.GROWTH_EDITORIAL_SYNC === "0") await store.refreshRuleSchedule();
      else {
        const state = await store.read();
        const now = new Date();
        await runTeam(now, async () => ({
          cards: teamPlan(workspaceView(state, {
            authConfigured:false, authenticated:false, writeEnabled:false, gitConfigured:false,
            schedulerEnabled:false, csrfToken:null,
          }, now)),
          calendar: await readRegistrationMonth(moscowDay(now).slice(0,7)).catch(() => null),
          publications: teamRegister(),
        }));
        startAgentDay(now);
      }
    } catch { /* Persistent last-good/error is read by API; never reset runtime state. */ }
    finally { running = false; }
  };
  void tick(); timer = setInterval(() => { void tick(); }, 60000); timer.unref();
}
