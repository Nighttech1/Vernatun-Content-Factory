export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {
    const { startProductionScheduler } = await import("./lib/studio-production/server");
    startProductionScheduler();
    const { startMediaResultsScheduler } = await import("./lib/growth-center/media-results-server");
    startMediaResultsScheduler();
    const { startVibeScheduler } = await import("./lib/growth-center/vibe-public");
    startVibeScheduler();
    const { startYouTubeScheduler } = await import("./lib/growth-center/youtube-source");
    startYouTubeScheduler();
  }
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {
    const { startMonthlyAnalyticsArchive } = await import("./lib/growth-center/analytics-store");
    startMonthlyAnalyticsArchive();
    const { startEditorialScheduler } = await import("./lib/growth-center/editorial-scheduler");
    startEditorialScheduler();
  }
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.GROWTH_WORKSPACE_SCHEDULER === "1" && process.env.NEXT_PHASE !== "phase-production-build") {
    const { startGrowthWorkspaceScheduler } = await import("./lib/growth-center/workspace-weekly");
    startGrowthWorkspaceScheduler();
  }
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {
    const { startInstagramReachScheduler } = await import("./lib/growth-center/instagram-reach");
    startInstagramReachScheduler();
  }
}
