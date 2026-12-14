"use client";

import { StudioModuleWorkspace, type StudioModuleWorkspaceProps } from "./StudioModuleWorkspace";

export function StudioModulePageClient(props: StudioModuleWorkspaceProps) {
  return <StudioModuleWorkspace {...props} />;
}
