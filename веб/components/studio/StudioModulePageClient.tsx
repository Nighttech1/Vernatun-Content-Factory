"use client";

import type { StudioModuleWorkspaceProps } from "./StudioModuleWorkspace";
import dynamic from "next/dynamic";
import { RouteLoadingSkeleton } from "@/components/shell/RouteLoadingSkeleton";

const StudioModuleWorkspace = dynamic(
  () =>
    import("@/components/studio/StudioModuleWorkspace").then(
      (m) => m.StudioModuleWorkspace,
    ),
  { loading: () => <RouteLoadingSkeleton variant="studio" /> },
);

export function StudioModulePageClient(props: StudioModuleWorkspaceProps) {
  return <StudioModuleWorkspace {...props} />;
}
