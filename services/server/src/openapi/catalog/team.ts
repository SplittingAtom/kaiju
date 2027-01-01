import type { CatalogArea } from "./build.js";
import { coreEntries } from "./team/core.js";
import { connectorsEntries } from "./team/connectors.js";
import { egressEntries } from "./team/egress.js";
import { membersEntries } from "./team/members.js";
import { policyEntries } from "./team/policy.js";
import { startersEntries } from "./team/starters.js";
import { teamAttentionDetails } from "./details/admin-attention.js";
import { teamSummaryDetails } from "./details/admin-summary.js";
import { teamDetails } from "./details/team/index.js";
import { teamAdminDetails } from "./details/team-admin.js";
import { teamGitDetails } from "./details/team-git.js";
import { teamSkillBackupDetails } from "./details/team-skill-backup.js";
import { teamWorkspaceRebuildDetails } from "./details/workspace-rebuild.js";

/**
 * OpenAPI catalog: the active team's administration and shared views (KOBE-727; routes in
 * `routes/team*.ts`, `budgets.ts`, `usage.ts`).
 */
export const teamAreas: readonly CatalogArea[] = [
  {
    tag: "Team",
    detailed: true,
    teamScoped: true,
    details: {
      ...teamDetails,
      ...teamAdminDetails,
      ...teamGitDetails,
      ...teamSkillBackupDetails,
      ...teamWorkspaceRebuildDetails,
      ...teamAttentionDetails,
      ...teamSummaryDetails,
    },
    description:
      "The active team: members, invitations, policy, connectors, egress, budgets, retention, audit " +
      "and settings. Team-scoped: send X-Kaiju-Team; changes need the named team permission.",
    entries: [
      ...coreEntries,
      ...connectorsEntries,
      ...egressEntries,
      ...membersEntries,
      ...policyEntries,
      ...startersEntries,
    ],
  },
];
