import type { KaijuDatabase } from "@kaiju/db";
import type { ServerDepsOptions } from "../deps-options.js";
import {
  deleteDeactivatedUserGrants,
  deleteReactivatedUserGrants,
} from "../connectors/grant-departures.js";
import { notifyWorkspaceAccess } from "../event-stream/access.js";
import { logger } from "../logger.js";
import { createOffboarding, type Offboarding } from "../offboarding/index.js";
import type { ProjectMounts } from "../projects/mounts.js";
import { endUserProjects } from "../projects/offboard.js";
import type { ServerRunOrchestrator } from "../runs/index.js";
import { createWorkspaceRebuild, type WorkspaceRebuild } from "../sandbox-lifecycle/rebuild.js";
import type { SandboxWire } from "../sandbox-wire/index.js";
import { stopUserSchedules } from "../schedules/offboard.js";
import {
  markMaintainedAgain,
  markUnmaintained,
  notifyUnmaintained,
} from "../skills/registry/maintainers.js";
import { endUserShares } from "../threads/share-scope.js";
import { UserLifecycle } from "../users/lifecycle.js";
import { createTeamHibernator, type TeamHibernator } from "../workspace-deletion/hibernate.js";

export interface LifecycleParts {
  readonly lifecycle: UserLifecycle;
  readonly offboarding: Offboarding;
  readonly workspaceRebuild: WorkspaceRebuild;
  readonly teamHibernator: TeamHibernator;
}

export interface LifecycleInputs {
  readonly db: KaijuDatabase["db"];
  readonly runs: ServerRunOrchestrator;
  readonly projectMounts: ProjectMounts;
  readonly sandboxWire: Pick<SandboxWire, "revalidateUser">;
}

/**
 * Downstream steps of deactivation and reactivation, offboarding (KOBE-28, D12), workspace
 * rebuilds (KOBE-739) and Workspace hibernation (KOBE-790). KOBE-1109: from createServerDeps,
 * unchanged; the step order is behaviour (`lifecycle.test.ts`).
 */
export function createLifecycleParts(
  options: Pick<ServerDepsOptions, "mailer" | "publicUrl" | "blobs" | "retentionPaused">,
  inputs: LifecycleInputs,
): LifecycleParts {
  const { db, runs, projectMounts, sandboxWire } = inputs;
  const lifecycle = new UserLifecycle();
  // First, while the sandbox still answers: pause the user's schedules, cancel scheduled runs (KOBE-180).
  lifecycle.on("deactivated", {
    name: "schedules",
    run: (userId) => stopUserSchedules(db, runs, userId),
  });
  // Their shared threads go private in every team (KOBE-221); reactivation does not share again.
  lifecycle.on("deactivated", {
    name: "thread-shares",
    run: (userId) => endUserShares(db, userId),
  });
  // Their checkouts and project rows end and their mounts go (Workspaces MT4, KOBE-578).
  lifecycle.on("deactivated", {
    name: "projects",
    run: (userId) => endUserProjects(db, projectMounts, userId),
  });
  // A deactivated user's sandboxes lose their connections on every replica at once (KOBE-13).
  lifecycle.on("deactivated", {
    name: "sandbox-wire",
    run: (userId) => sandboxWire.revalidateUser(userId),
  });
  // Their open file change streams recheck at once (KOBE-496; sessions are gone by now).
  lifecycle.on("deactivated", {
    name: "workspace-changes",
    run: (userId) => notifyWorkspaceAccess(db, userId),
  });
  // Their connector keys and OAuth tokens in every team are deleted (KOBE-696); the offboarding
  // sweep finishes the job if this fails.
  lifecycle.on("deactivated", {
    name: "connector-grants",
    run: async (userId) => {
      await deleteDeactivatedUserGrants(db, userId);
    },
  });
  // The last active maintainer of a catalog skill leaves: Unmaintained, Site admins emailed (KOBE-332).
  lifecycle.on("deactivated", {
    name: "catalog-maintainers",
    run: async (userId) => {
      const skills = await markUnmaintained(db, userId);
      await notifyUnmaintained(
        { db, mailer: options.mailer, publicUrl: new URL(options.publicUrl).origin },
        skills,
      );
    },
  });
  // Grants a failed "connector-grants" deactivation step left behind never work again (KOBE-696).
  lifecycle.on("reactivated", {
    name: "connector-grants",
    run: async (userId) => {
      await deleteReactivatedUserGrants(db, userId);
    },
  });
  lifecycle.on("reactivated", {
    name: "catalog-maintainers",
    run: (userId) => markMaintainedAgain(db, userId),
  });
  const offboarding = createOffboarding({
    db,
    blobs: options.blobs,
    paused: options.retentionPaused ?? false,
    log: logger.child({ component: "offboarding" }),
  });
  const workspaceRebuild = createWorkspaceRebuild({
    db,
    log: logger.child({ component: "workspace-rebuild" }),
  });
  const teamHibernator = createTeamHibernator(
    db,
    logger.child({ component: "workspace-deletion" }),
  );
  // Deactivation destroys the user's sandboxes in every team now; volumes stay 30 days (D12).
  lifecycle.on("deactivated", {
    name: "sandbox-offboarding",
    run: (userId) => offboarding.offboardUser(userId, "deactivated"),
  });
  // A reactivated member's 30-day records reopen, so a later departure starts afresh (KOBE-386).
  lifecycle.on("reactivated", {
    name: "sandbox-offboarding-reopen",
    run: (userId) => offboarding.reopen(userId),
  });
  return { lifecycle, offboarding, workspaceRebuild, teamHibernator };
}
