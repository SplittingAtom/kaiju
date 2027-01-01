"use client";

import { useMemo } from "react";
import { listTeamMembers, type TeamMember } from "../../lib/admin/api/team/members";
import { createProjectsApi, type ProjectAgent, type ProjectsApi } from "../../lib/projects/api";
import { createCommitsApi, type ProjectCommitsApi } from "../../lib/projects/commits-api";
import { createDirectFiles, type DirectFiles } from "../../lib/projects/direct-files";
import { createDirectSaveApi } from "../../lib/projects/direct-save";
import { useTeamAccess } from "../admin/console-context";
import { useResource, type ResourceState } from "../admin/use-resource";

/** The projects API of the active team. */
export function useProjectsApi(): ProjectsApi {
  const teamId = useTeamAccess().team.id;
  return useMemo(() => createProjectsApi(teamId), [teamId]);
}

/** The project commits API (checkouts, history) of the active team. */
export function useCommitsApi(): ProjectCommitsApi {
  const teamId = useTeamAccess().team.id;
  return useMemo(() => createCommitsApi(teamId), [teamId]);
}

/** Files of a project or shared folder that saves directly (KOBE-1203), by its id. */
export function useDirectFiles(): DirectFiles {
  const teamId = useTeamAccess().team.id;
  const { files } = useProjectsApi();
  return useMemo(() => createDirectFiles(createDirectSaveApi(teamId), files), [teamId, files]);
}

/** Team people by id, so member lists show names. Failure only means ids are shown instead. */
export function useRoster(): {
  readonly state: ResourceState<readonly TeamMember[]>;
  readonly nameOf: (userId: string) => string;
} {
  const teamId = useTeamAccess().team.id;
  const { state } = useResource(() => listTeamMembers(teamId));
  const nameOf = (userId: string): string =>
    (state.status === "ready" ? state.data.find((m) => m.userId === userId)?.name : undefined) ??
    `User ${userId.slice(0, 8)}`;
  return { state, nameOf };
}

/** Agents a project can default to; an empty list when they cannot be loaded. */
export function useProjectAgents(api: ProjectsApi): readonly ProjectAgent[] {
  const { state } = useResource(() => api.agents());
  return state.status === "ready" ? state.data : [];
}
