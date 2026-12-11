"use client";

import { createContext, useContext, type ReactNode } from "react";
import { DEVELOPMENT_BUILD, type BuildInfo } from "./build-info";

/**
 * The running image's build (KOBE-837) for client components (KOBE-1000: the What's new dialog
 * names it). The root layout reads it on the server per request and provides it here; without a
 * provider (tests, pages rendered on their own) it is a development build.
 */
const BuildInfoContext = createContext<BuildInfo>(DEVELOPMENT_BUILD);

export function BuildInfoProvider({
  value,
  children,
}: {
  readonly value: BuildInfo;
  readonly children: ReactNode;
}) {
  return <BuildInfoContext.Provider value={value}>{children}</BuildInfoContext.Provider>;
}

export function useBuildInfo(): BuildInfo {
  return useContext(BuildInfoContext);
}
