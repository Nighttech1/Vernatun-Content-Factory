import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingIncludes: {
    "/api/growth-workspace/analytics{,/**}": ["./scripts/growth-analytics-store.py"],
  },
  // C-team-brief-n-indicator — hide Next.js DevTools bottom-left «N»
  devIndicators: false,
};

export default nextConfig;
