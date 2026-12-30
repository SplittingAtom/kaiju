import { agentQuestionWaitMinutesSchema } from "@kaiju/protocol";
import {
  readAgentQuestionWaitMinutes,
  storeAgentQuestionWaitMinutes,
} from "../agent-questions/settings.js";
import { Hono } from "hono";
import { z } from "zod";
import {
  AUDIT_PII_RETENTION_KEY,
  FILE_VERSION_KEEP_DAYS_KEY,
  FILE_VERSION_KEEP_VERSIONS_KEY,
  FILE_VERSION_RETENTION_LIMITS,
  KAIJU_MCP_MODES,
  auditPiiRetentionHoursSchema,
  eq,
  gitAllowedHostsSchema,
  readGitSiteSettings,
  inArray,
  sessionSsoContexts,
  sessions,
  siteSettings,
  readAuditPiiRetentionHours,
  readFileVersionRetention,
  type KaijuTx,
  WORKSPACE_DELETION_RULES,
  readWorkspaceDeletionRule,
  setWorkspaceDeletionRule,
  WorkspaceDeletionRuleError,
} from "@kaiju/db";
import { REQUIRE_TWO_FACTOR, readRequireTwoFactor, type AuthVariables } from "../auth/session.js";
import { recordAudit } from "../audit/record.js";
import { requireSitePermission } from "../authz/middleware.js";
import { siteRoleAllows } from "../authz/permissions.js";
import type { ServerDeps } from "../deps.js";
import {
  KAIJU_LIMIT_MAX,
  KAIJU_LIMIT_MIN,
  readKaijuLimits,
  storeKaijuLimit,
} from "../kaiju-mcp/limits.js";
import { readKaijuMode, storeKaijuMode } from "../kaiju-mcp/switches.js";
import { storeGitSiteSettings } from "../git/site-settings.js";
import { readSmartStartersAllowed, storeSmartStartersAllowed } from "../smart-starters/settings.js";
import {
  readContextStartersAllowed,
  storeContextStartersAllowed,
} from "../context-starters/settings.js";
import { readJson } from "../http/request.js";
import { dictationProviderSchema } from "@kaiju/protocol";
import {
  dictationSettingsProblem,
  readDictationSettings,
  storeDictationSettings,
} from "../dictation/settings.js";
import { aliasSchema } from "../models/schemas.js";
import { currentSetupMode, storeSetupMode } from "../skills/quick-setup/mode.js";
import {
  elicitationTimeoutMinutesSchema,
  readElicitationTimeoutMinutes,
  storeElicitationTimeoutMinutes,
} from "../mcp/elicitation/settings.js";
import {
  readResourceReadMaxMib,
  resourceReadMaxMibSchema,
  storeResourceReadMaxMib,
} from "../connectors/resource-settings.js";
import {
  publishMinOrbitScoreSchema,
  readPublishMinOrbitScore,
  storePublishMinOrbitScore,
} from "../agents/orbit-gate/min-score.js";

export const settingsSchema = z
  .strictObject({
    requireTwoFactor: z.boolean().optional(),
    /** Hours audit rows keep their client IP and user agent (KOBE-17): 1-8760, default 12. */
    auditPiiRetentionHours: auditPiiRetentionHoursSchema.optional(),
    /** The Kaiju MCP site switch (KOBE-623, KA5): `off`, `docs` (default) or `admin`. */
    kaijuMcpMode: z.enum(KAIJU_MCP_MODES).optional(),
    /** Per-person Kaiju admin reads per minute (KOBE-814): 1-10000, default 60. */
    kaijuReadsPerMinute: z.number().int().min(KAIJU_LIMIT_MIN).max(KAIJU_LIMIT_MAX).optional(),
    /** Per-person Kaiju admin writes per hour (KOBE-814): 1-10000, default 30. */
    kaijuWritesPerHour: z.number().int().min(KAIJU_LIMIT_MIN).max(KAIJU_LIMIT_MAX).optional(),
    /** Workspace git (KOBE-757, G3): Git connections allowed on this Site (default true). */
    gitConnectionsEnabled: z.boolean().optional(),
    /** Hosts Workspaces may connect to (`github.com`, `*.example.com`); [] = any host. */
    gitAllowedHosts: gitAllowedHostsSchema.optional(),
    /**
     * Who may delete a Workspace (KOBE-788, delete-workspace §5.2): `two_admins` (default; a Site
     * admin requests, a second approves) or `owner_only`. Changed by the Site owner only.
     */
    workspaceDeletionRule: z.enum(WORKSPACE_DELETION_RULES).optional(),
    /** File versions kept per file whatever their age (KOBE-877, HI5): 1-1000, default 50. */
    fileVersionKeepVersions: z
      .number()
      .int()
      .min(FILE_VERSION_RETENTION_LIMITS.keepVersions.min)
      .max(FILE_VERSION_RETENTION_LIMITS.keepVersions.max)
      .optional(),
    /** Days every file version is kept whatever its number (KOBE-877): 1-3650, default 30. */
    fileVersionKeepDays: z
      .number()
      .int()
      .min(FILE_VERSION_RETENTION_LIMITS.keepDays.min)
      .max(FILE_VERSION_RETENTION_LIMITS.keepDays.max)
      .optional(),
    /** Whether Workspaces may turn Smart Starters on (KOBE-893, SS2): default true. */
    smartStartersAllowed: z.boolean().optional(),
    /** Whether Workspaces may use suggestions for attachments (KOBE-1001, CS-4): default true. */
    contextStartersAllowed: z.boolean().optional(),
    /**
     * Skills Setup mode (KOBE-993, QS-7): true turns it on for 7 days (again: restarts them),
     * false turns it off. Audited as `quick_setup.mode_changed`.
     */
    skillsSetupMode: z.boolean().optional(),
    /**
     * Minutes a connector's request for a member's input waits for an answer (KOBE-986, EL-4):
     * 1-30, default 10. Audited as `site.settings.updated`.
     */
    mcpElicitationTimeoutMinutes: elicitationTimeoutMinutesSchema.optional(),
    /**
     * Minutes an agent's question (`ask_user`) waits for the member (KOBE-1169, AU-3): 1-60,
     * default 30. Audited as `site.settings.updated`.
     */
    agentQuestionWaitMinutes: agentQuestionWaitMinutesSchema.optional(),
    /**
     * Minimum Orbit score to publish a widened agent (KOBE-1033, Agent builder AB-8): 0-100,
     * default 80. Audited as `site.settings.updated`.
     */
    agentsPublishMinOrbitScore: publishMinOrbitScoreSchema.optional(),
    /**
     * Where composer dictation is transcribed (KOBE-1070): `browser` (default) or `site_model`
     * (the catalog transcription model `dictationModelAlias`, which `site_model` needs).
     * Audited as `site.settings.updated`.
     */
    dictationProvider: dictationProviderSchema.optional(),
    dictationModelAlias: aliasSchema.nullable().optional(),
    /**
     * The most one connector resource read passes on, MiB (KOBE-1119, CR-6): 1 to the chart's
     * ceiling (`mcpResourceReadCeilingMib`), default 4. Audited as `site.settings.updated`.
     */
    mcpResourceReadMaxMib: resourceReadMaxMibSchema.optional(),
    // The three Kaiju fields under their pre-rename names, accepted for one release (KOBE-826) from
    // a web pod of the release before the rename; the new name wins when both are sent. KOBE-754.
    kobeMcpMode: z.enum(KAIJU_MCP_MODES).optional(),
    kobeReadsPerMinute: z.number().int().min(KAIJU_LIMIT_MIN).max(KAIJU_LIMIT_MAX).optional(),
    kobeWritesPerHour: z.number().int().min(KAIJU_LIMIT_MIN).max(KAIJU_LIMIT_MAX).optional(),
  })
  .refine(
    (v) =>
      v.requireTwoFactor !== undefined ||
      v.auditPiiRetentionHours !== undefined ||
      (v.kaijuMcpMode ?? v.kobeMcpMode) !== undefined ||
      (v.kaijuReadsPerMinute ?? v.kobeReadsPerMinute) !== undefined ||
      (v.kaijuWritesPerHour ?? v.kobeWritesPerHour) !== undefined ||
      v.gitConnectionsEnabled !== undefined ||
      v.gitAllowedHosts !== undefined ||
      v.workspaceDeletionRule !== undefined ||
      v.fileVersionKeepVersions !== undefined ||
      v.fileVersionKeepDays !== undefined ||
      v.smartStartersAllowed !== undefined ||
      v.contextStartersAllowed !== undefined ||
      v.skillsSetupMode !== undefined ||
      v.mcpElicitationTimeoutMinutes !== undefined ||
      v.agentQuestionWaitMinutes !== undefined ||
      v.agentsPublishMinOrbitScore !== undefined ||
      v.dictationProvider !== undefined ||
      v.dictationModelAlias !== undefined ||
      v.mcpResourceReadMaxMib !== undefined,
    { message: "Change at least one setting." },
  );

async function store(tx: KaijuTx, key: string, value: string): Promise<void> {
  await tx
    .insert(siteSettings)
    .values({ key, value })
    .onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: new Date() } });
}

/** Site settings (site Owner/Admin only). Each change is audited. */
export function siteSettingsRoutes(deps: ServerDeps): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  const db = deps.database.db;

  app.use(requireSitePermission("site.settings.manage"));

  const current = async () => {
    const limits = await readKaijuLimits(db);
    const git = await readGitSiteSettings(db);
    const kaijuMcpMode = await readKaijuMode(db);
    const fileVersions = await readFileVersionRetention(db);
    const setupMode = await currentSetupMode(db);
    const dictation = await readDictationSettings(db);
    return {
      requireTwoFactor: await readRequireTwoFactor(deps),
      auditPiiRetentionHours: await readAuditPiiRetentionHours(db),
      kaijuMcpMode,
      kaijuReadsPerMinute: limits.readsPerMinute,
      kaijuWritesPerHour: limits.writesPerHour,
      gitConnectionsEnabled: git.enabled,
      gitAllowedHosts: git.allowedHosts,
      workspaceDeletionRule: await readWorkspaceDeletionRule(db),
      fileVersionKeepVersions: fileVersions.keepVersions,
      fileVersionKeepDays: fileVersions.keepDays,
      smartStartersAllowed: await readSmartStartersAllowed(db),
      contextStartersAllowed: await readContextStartersAllowed(db),
      skillsSetupMode: setupMode.on,
      skillsSetupModeUntil: setupMode.until,
      mcpElicitationTimeoutMinutes: await readElicitationTimeoutMinutes(db),
      agentQuestionWaitMinutes: await readAgentQuestionWaitMinutes(db),
      agentsPublishMinOrbitScore: await readPublishMinOrbitScore(db),
      dictationProvider: dictation.provider,
      dictationModelAlias: dictation.modelAlias,
      mcpResourceReadMaxMib: await readResourceReadMaxMib(db, deps.mcpResourceReadCeilingMib),
      mcpResourceReadCeilingMib: deps.mcpResourceReadCeilingMib,
      // Also under the pre-rename names for one release (KOBE-826), for a web pod of the release
      // before the rename during a rolling upgrade. KOBE-754 removes them.
      kobeMcpMode: kaijuMcpMode,
      kobeReadsPerMinute: limits.readsPerMinute,
      kobeWritesPerHour: limits.writesPerHour,
    };
  };

  app.get("/", async (c) => c.json(await current()));

  app.put("/", async (c) => {
    const parsed = settingsSchema.safeParse(await readJson(c, null));
    if (!parsed.success) {
      return c.json(
        {
          code: "invalid_request",
          message:
            "Send requireTwoFactor (true or false), auditPiiRetentionHours (1-8760) and/or " +
            "kaijuMcpMode (off, docs or admin), kaijuReadsPerMinute and/or kaijuWritesPerHour (1-10000), " +
            "gitConnectionsEnabled (true or false) and/or gitAllowedHosts (up to 50 host names " +
            "such as github.com or *.example.com), workspaceDeletionRule (two_admins or " +
            "owner_only), fileVersionKeepVersions (1-1000) and fileVersionKeepDays (1-3650), and/or " +
            "smartStartersAllowed, contextStartersAllowed and skillsSetupMode (true or false), and/or " +
            "mcpElicitationTimeoutMinutes (1-30), agentQuestionWaitMinutes (1-60), agentsPublishMinOrbitScore (0-100), " +
            "mcpResourceReadMaxMib (1 to the chart's ceiling), and/or dictationProvider (browser or site_model) " +
            "and dictationModelAlias (a transcription model's alias, or null).",
        },
        400,
      );
    }
    const {
      requireTwoFactor,
      auditPiiRetentionHours,
      gitConnectionsEnabled,
      gitAllowedHosts,
      workspaceDeletionRule,
      fileVersionKeepVersions,
      fileVersionKeepDays,
      smartStartersAllowed,
      contextStartersAllowed,
      skillsSetupMode,
      mcpElicitationTimeoutMinutes,
      agentQuestionWaitMinutes,
      agentsPublishMinOrbitScore,
      dictationProvider,
      dictationModelAlias,
      mcpResourceReadMaxMib,
    } = parsed.data;
    if (
      mcpResourceReadMaxMib !== undefined &&
      mcpResourceReadMaxMib > deps.mcpResourceReadCeilingMib
    ) {
      return c.json(
        {
          code: "invalid_request",
          message: `mcpResourceReadMaxMib can be at most ${deps.mcpResourceReadCeilingMib} (this Site's ceiling).`,
        },
        400,
      );
    }
    const kaijuMcpMode = parsed.data.kaijuMcpMode ?? parsed.data.kobeMcpMode;
    const kaijuReadsPerMinute = parsed.data.kaijuReadsPerMinute ?? parsed.data.kobeReadsPerMinute;
    const kaijuWritesPerHour = parsed.data.kaijuWritesPerHour ?? parsed.data.kobeWritesPerHour;
    // Lowering the requirement weakens every account: Owner only.
    if (requireTwoFactor === false && c.get("siteRole") !== "owner") {
      return c.json(
        { code: "forbidden", message: "Only the Owner can turn off required 2FA." },
        403,
      );
    }
    // Who may delete a Workspace: Owner only (setWorkspaceDeletionRule checks it again).
    if (
      workspaceDeletionRule !== undefined &&
      !siteRoleAllows(c.get("siteRole"), "site.settings.workspace_deletion")
    ) {
      return c.json(
        {
          code: "forbidden",
          message: "Only the Site owner can change who may delete a workspace.",
        },
        403,
      );
    }
    const dictationChange = {
      ...(dictationProvider === undefined ? {} : { provider: dictationProvider }),
      ...(dictationModelAlias === undefined ? {} : { modelAlias: dictationModelAlias }),
    };
    const dictating = dictationProvider !== undefined || dictationModelAlias !== undefined;
    try {
      const problem = await db.transaction(async (tx) => {
        // KOBE-1070: checked first, so a refused dictation change stores nothing else either.
        if (dictating) {
          const why = await dictationSettingsProblem(tx, dictationChange);
          if (why !== undefined) return why;
        }
        // Audit last: every write first, then one event per submitted setting.
        if (requireTwoFactor !== undefined) {
          await store(tx, REQUIRE_TWO_FACTOR, String(requireTwoFactor));
        }
        // Requiring 2FA ends every SSO session whose sign-in did not prove MFA (KOBE-629 review
        // M1): such a session could never pass again, and must not live on at /api/auth/*.
        if (requireTwoFactor === true) await endSsoSessionsWithoutMfa(tx);
        if (auditPiiRetentionHours !== undefined) {
          await store(tx, AUDIT_PII_RETENTION_KEY, String(auditPiiRetentionHours));
        }
        if (requireTwoFactor !== undefined) {
          await recordAudit(tx, {
            action: "site.settings.updated",
            target: { setting: "require_two_factor", value: requireTwoFactor },
          });
        }
        if (auditPiiRetentionHours !== undefined) {
          await recordAudit(tx, {
            action: "site.settings.updated",
            target: { setting: "audit_pii_retention_hours", value: auditPiiRetentionHours },
          });
        }
        if (kaijuMcpMode !== undefined) await storeKaijuMode(tx, kaijuMcpMode);
        if (kaijuReadsPerMinute !== undefined)
          await storeKaijuLimit(tx, "read", kaijuReadsPerMinute);
        if (kaijuWritesPerHour !== undefined)
          await storeKaijuLimit(tx, "write", kaijuWritesPerHour);
        if (gitConnectionsEnabled !== undefined || gitAllowedHosts !== undefined) {
          await storeGitSiteSettings(tx, {
            ...(gitConnectionsEnabled !== undefined ? { enabled: gitConnectionsEnabled } : {}),
            ...(gitAllowedHosts !== undefined ? { allowedHosts: gitAllowedHosts } : {}),
          });
        }
        await storeFileVersionRetention(tx, {
          keepVersions: fileVersionKeepVersions,
          keepDays: fileVersionKeepDays,
        });
        if (smartStartersAllowed !== undefined) {
          await storeSmartStartersAllowed(tx, smartStartersAllowed);
        }
        if (contextStartersAllowed !== undefined) {
          await storeContextStartersAllowed(tx, contextStartersAllowed);
        }
        if (skillsSetupMode !== undefined) await storeSetupMode(tx, skillsSetupMode);
        if (mcpElicitationTimeoutMinutes !== undefined) {
          await storeElicitationTimeoutMinutes(tx, mcpElicitationTimeoutMinutes);
        }
        if (agentQuestionWaitMinutes !== undefined) {
          await storeAgentQuestionWaitMinutes(tx, agentQuestionWaitMinutes);
        }
        if (agentsPublishMinOrbitScore !== undefined) {
          await storePublishMinOrbitScore(tx, agentsPublishMinOrbitScore);
        }
        if (dictating) await storeDictationSettings(tx, dictationChange);
        if (mcpResourceReadMaxMib !== undefined) {
          await storeResourceReadMaxMib(tx, mcpResourceReadMaxMib, deps.mcpResourceReadCeilingMib);
        }
        if (workspaceDeletionRule !== undefined) {
          const change = await setWorkspaceDeletionRule(tx, {
            actorId: c.get("user").id,
            rule: workspaceDeletionRule,
          });
          if (change.changed) {
            await recordAudit(tx, {
              action: "governance.workspace_deletion_rule.changed",
              target: { rule: change.rule, previous: change.previous },
            });
          }
        }
        return undefined;
      });
      if (problem !== undefined) {
        return c.json(
          {
            code: problem,
            message:
              problem === "model_required"
                ? "Choose the transcription model before turning on Site model dictation."
                : "That alias is not a transcription model in the catalog. Add it under Site → Models first.",
          },
          400,
        );
      }
    } catch (err) {
      // The owner lost the role between the check above and the write.
      if (!(err instanceof WorkspaceDeletionRuleError)) throw err;
      return c.json({ code: err.code, message: err.message }, 403);
    }
    return c.json(await current());
  });

  return app;
}

async function endSsoSessionsWithoutMfa(tx: KaijuTx): Promise<void> {
  const weak = tx
    .select({ id: sessionSsoContexts.sessionId })
    .from(sessionSsoContexts)
    .where(eq(sessionSsoContexts.mfaSatisfied, false));
  await tx.delete(sessions).where(inArray(sessions.id, weak));
}

/**
 * File version retention (KOBE-877, html-iteration HI5; read by the nightly sweep, KOBE-876): each
 * given value stored and audited as `site.settings.updated` when it differs from the value in
 * force (a missing or malformed row counts as the default).
 */
async function storeFileVersionRetention(
  tx: KaijuTx,
  change: { readonly keepVersions: number | undefined; readonly keepDays: number | undefined },
): Promise<void> {
  if (change.keepVersions === undefined && change.keepDays === undefined) return;
  const now = await readFileVersionRetention(tx);
  const settings = [
    [
      FILE_VERSION_KEEP_VERSIONS_KEY,
      "file_version_keep_versions",
      change.keepVersions,
      now.keepVersions,
    ],
    [FILE_VERSION_KEEP_DAYS_KEY, "file_version_keep_days", change.keepDays, now.keepDays],
  ] as const;
  for (const [key, setting, value, current] of settings) {
    if (value === undefined || value === current) continue;
    await store(tx, key, String(value));
    await recordAudit(tx, { action: "site.settings.updated", target: { setting, value } });
  }
}
