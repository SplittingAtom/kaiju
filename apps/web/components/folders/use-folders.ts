"use client";

import { useMemo } from "react";
import { createFoldersApi, type FoldersApi } from "../../lib/folders/api";
import { useTeamAccess } from "../admin/console-context";

/** The shared folders API of the active team (KOBE-1204). */
export function useFoldersApi(): FoldersApi {
  const teamId = useTeamAccess().team.id;
  return useMemo(() => createFoldersApi(teamId), [teamId]);
}
