import type { ForwardDestination } from "../../audit/forward/types.js";
import type { CnpgReader } from "./data/cnpg-reader.js";

/**
 * The sources the SH-3 checks (KOBE-930) read besides the database. They are added to
 * `SystemCheckContext` here (module augmentation), so the registry file stays as SH-1 left it and
 * SH-2 can add its own the same way. Every source is optional: a missing one makes its checks
 * answer `unknown` (or "not configured"), never red. Built by `buildSh3Sources()` (sources-build.ts)
 * in the server process.
 */

/** What the audit anchor logger last verified (KOBE-930 adds it to `AuditAnchorLogger`). */
export interface AnchorVerification {
  /** When this replica's anchor logger started. */
  readonly startedAt: Date;
  /** When a range of the chain was last verified intact; null before the first. */
  readonly verifiedAt: Date | null;
  /** A verification found the chain altered (stays set: the anchor keeps failing). */
  readonly broken: boolean;
}

/** The database's volumes: a CloudNativePG cluster's claims, or one named claim. */
export type PgVolume =
  | { readonly namespace: string; readonly cluster: string; readonly claim?: undefined }
  | { readonly namespace: string; readonly claim: string; readonly cluster?: undefined };

/** A `/healthz` probe of an in-cluster service: answers, or not (never why). */
export type ServiceProbe = () => Promise<boolean>;

export type TlsProbeResult =
  | { readonly ok: true; readonly validTo: Date }
  | { readonly ok: false; readonly reason: "unreachable" | "invalid" };

export interface Sh3Sources {
  /** The CNPG cluster and its backups (chart `postgres.mode=cnpg` + `systemHealth.cnpg.enabled`). */
  readonly cnpg?: CnpgReader;
  /** CNPG reads are set up (`systemHealth.cnpg` names the cluster), with or without a reader. */
  readonly cnpgExpected?: boolean;
  /**
   * Where the database's volumes are (KOBE-966), for `pg_disk`: the chart's CloudNativePG cluster
   * in the release namespace, or `systemHealth.postgresVolume` for an external Postgres in the
   * cluster. Absent: not configured.
   */
  readonly pgVolume?: PgVolume;
  readonly auditAnchor?: () => AnchorVerification;
  /** Audit forwarding destinations configured on this install (empty: forwarding off). */
  readonly auditForwarding?: readonly ForwardDestination[];
  /** Whether SMTP is configured (mail check). */
  readonly mailConfigured?: boolean;
  readonly proxies?: { readonly egress_proxy?: ServiceProbe; readonly mcp_proxy?: ServiceProbe };
  /** TLS handshake to the public URL; absent when it is not https. */
  readonly tls?: () => Promise<TlsProbeResult>;
  /** The newest migration bundled in this server image (journal `when`); default: read once. */
  readonly bundledMigration?: () => number;
}

declare module "../checks.js" {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface SystemCheckContext extends Sh3Sources {}
}
