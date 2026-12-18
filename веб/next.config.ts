import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingIncludes: {
    "/api/studio-production{,/**}": ["./scripts/studio-production-store.py", "./scripts/studio_prototypes.py", "./scripts/studio_reel_story.py", "./scripts/studio_chat_folder.py"],
    "/api/growth-workspace/analytics{,/**}": ["./scripts/growth-analytics-store.py"],
  },
  // C-team-brief-n-indicator — hide Next.js DevTools bottom-left «N»
  devIndicators: false,
};

export default nextConfig;
