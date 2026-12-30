/** Site console: settings (`/v1/site`, site.settings.manage; turning 2FA off: Owner only). Responses arrive camelized. */
import { apiRequest, type ApiResult } from "../../../api/client";

export interface SiteSettings {
  readonly requireTwoFactor: boolean;
  /** Hours audit events keep the client IP and user agent (KOBE-17): 1-8760, default 12. */
  readonly auditPiiRetentionHours?: number;
  /**
   * The Kaiju MCP site switch (KOBE-623, spec kobe-admin-mcp §6, KA5): `off` (no Kaiju connector),
   * `docs` (docs tools only; the default) or `admin` (docs plus the admin tools each team turns
   * on). Absent from servers that predate it.
   */
  readonly kaijuMcpMode?: KaijuMcpMode;
  /** Per-person Kaiju admin reads per minute (KOBE-814): 1-10000, default 60. Absent on older servers. */
  readonly kaijuReadsPerMinute?: number;
  /** Per-person Kaiju admin writes per hour (KOBE-814): 1-10000, default 30. Absent on older servers. */
  readonly kaijuWritesPerHour?: number;
  /** Workspace git (KOBE-757, spec G3): Git connections allowed on this Site (default true). */
  readonly gitConnectionsEnabled?: boolean;
  /** Hosts Workspaces may connect to (`github.com`, `*.example.com`); empty = any host. */
  readonly gitAllowedHosts?: readonly string[];
  /**
   * Who may delete a Workspace (KOBE-788, spec delete-workspace §5.2): `two_admins` (default) or
   * `owner_only`. Only the Site owner changes it. Absent on older servers.
   */
  readonly workspaceDeletionRule?: "two_admins" | "owner_only";
  /** File versions kept per file whatever their age (KOBE-877): 1-1000, default 50. */
  readonly fileVersionKeepVersions?: number;
  /** Days every file version is kept whatever its number (KOBE-877): 1-3650, default 30. */
  readonly fileVersionKeepDays?: number;
  /**
   * Whether Workspaces may turn Smart Starters on (KOBE-893/896, spec smart-starters SS2): default
   * true. Absent on older servers.
   */
  readonly smartStartersAllowed?: boolean;
  /**
   * Whether Workspaces may offer suggestions for attachments (context-aware starters, KOBE-1002,
   * spec smart-starters §7.3, CS-4): default true. Absent on older servers.
   */
  readonly contextStartersAllowed?: boolean;
  /**
   * Skills QuickSetup's Setup mode (KOBE-993): on lets Site admins use QuickSetup on the Skills
   * page; the server turns it off itself after 7 days (audited). Absent on older servers.
   * Sending `true` while on restarts the 7 days.
   */
  readonly skillsSetupMode?: boolean;
  /** When Setup mode turns itself off (ISO), or null while it is off. */
  readonly skillsSetupModeUntil?: string | null;
  /**
   * Minutes a connector's request for a member's input waits before it is declined (KOBE-986,
   * EL-4): 1-30, default 10. Absent on older servers.
   */
  readonly mcpElicitationTimeoutMinutes?: number;
  /**
   * Minutes an agent's questions (`ask_user`) wait for the member (KOBE-1172, AU-3): 1-60,
   * default 30. Absent on older servers.
   */
  readonly agentQuestionWaitMinutes?: number;
  /**
   * Minimum Orbit score to publish a widened agent (KOBE-1033, Agent builder AB-8): 0-100,
   * default 80. Absent on older servers.
   */
  readonly agentsPublishMinOrbitScore?: number;
  /**
   * Where composer dictation is transcribed (KOBE-1070): `browser` (default) or `site_model`
   * (the catalog transcription model `dictationModelAlias`). Absent on older servers.
   */
  readonly dictationProvider?: DictationProvider;
  readonly dictationModelAlias?: string | null;
  /**
   * The most one connector resource read passes on, MiB (KOBE-1119, CR-6): 1 to
   * `mcpResourceReadCeilingMib` (the chart's ceiling, read-only here), default 4. Absent on
   * older servers.
   */
  readonly mcpResourceReadMaxMib?: number;
  readonly mcpResourceReadCeilingMib?: number;
}

/** The read cap's default (CR-6); the server holds the bounds and validates them again. */
export const RESOURCE_READ_DEFAULT_MIB = 4;

export type DictationProvider = "browser" | "site_model";

/** Bounds and defaults of file version retention (the server validates them again). */
export const FILE_VERSION_RETENTION = {
  versions: { min: 1, max: 1000, default: 50 },
  days: { min: 1, max: 3650, default: 30 },
} as const;

/** Bounds and defaults of the Kaiju admin limits (the server validates them again). */
export const KAIJU_LIMITS = {
  min: 1,
  max: 10_000,
  readsDefault: 60,
  writesDefault: 30,
} as const;

export type KaijuMcpMode = "off" | "docs" | "admin";

export const KAIJU_MCP_MODE_LABELS: Readonly<Record<KaijuMcpMode, string>> = {
  off: "Off",
  docs: "Docs only",
  admin: "Docs and admin tools",
};

/** Bounds of `auditPiiRetentionHours` (the server validates them again). */
export const AUDIT_PII_RETENTION_HOURS = { min: 1, max: 8760, default: 12 } as const;

/** Sends only the settings given; each change is audited. */
export function putSiteSettings(change: Partial<SiteSettings>): Promise<ApiResult<SiteSettings>> {
  return apiRequest("/v1/site/settings", { method: "PUT", json: { ...change } });
}

export function getSiteSettings(): Promise<ApiResult<SiteSettings>> {
  return apiRequest("/v1/site/settings");
}
