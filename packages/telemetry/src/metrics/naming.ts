/**
 * Naming and cardinality rules for Kaiju's Prometheus metrics (KOBE-854; docs/metrics.md).
 *
 * - Names: `kaiju_` prefix, snake case, units in the name (`_seconds`, `_bytes`), counters end in
 *   `_total`, nothing else does.
 * - Labels: a closed allowlist of low-cardinality names. Never a user, thread, run or sandbox id,
 *   a prompt, an email or any free text. `team` is added by the helper only, as an opaque uuid,
 *   and only when the install turns it on (`metrics.teamLabel`).
 * - Values: short identifiers only (route templates, enums, catalog ids); anything else is
 *   recorded as `invalid`.
 *
 * Adding a label name (DW-10, ...): add it to `ALLOWED_LABELS` with a comment on what bounds it,
 * and to the cardinality table in docs/metrics.md.
 */

export type MetricKind = "counter" | "histogram" | "gauge";

/** Every label name a Kaiju metric may carry, each bounded by code or by the site's catalog. */
export const ALLOWED_LABELS = [
  "component", // build info: kaiju-<service> (`service` is a target label)
  "version", // build info
  "build_sha", // build info
  "build_date", // build info
  "build_number", // build info: MMDDYY-n (KOBE-1000, WN-4) or none
  "method", // HTTP method
  "route", // route template, never the raw path
  "status", // HTTP status code
  "outcome", // closed enum per metric
  "reason", // closed enum per metric
  "kind", // closed enum per metric (tool kind, sandbox event kind ...)
  "direction", // in | out
  "provider", // model provider id from the site catalog
  "model", // catalog model id
  "connector", // connector id (site/team registered, bounded by the registry)
  "task", // background job name (fixed in code; `job` is Prometheus's target label)
  "pool", // Postgres pool name (fixed in code)
  "state", // closed enum (pool in_use | idle ...)
  "listener", // LISTEN client name (fixed in code)
  "process", // server | scheduler
  "phase", // closed enum
  "metric", // web vital name (KOBE-1082): a fixed set in the web-vitals route
  "step", // closed enum per metric (send steps, KOBE-1085)
  "team", // opaque team uuid, only behind metrics.teamLabel (added by the helper)
] as const;

export type LabelName = (typeof ALLOWED_LABELS)[number];

/**
 * Explicitly refused, with a clearer message than "not allowlisted": personal or free-text fields,
 * and the labels Prometheus attaches itself (a clash renames ours to `exported_*`).
 */
const TARGET_LABELS = /^(job|instance|service|namespace|pod|endpoint|container|node|le|quantile)$/;
const DENIED =
  /user|thread|prompt|e?mail|message|content|text|query|url|path|^ip$|^ip_|_ip$|session|run_?id|sandbox_?id|token|secret|password|^name$|title|body/i;

const METRIC_NAME = /^kaiju_[a-z][a-z0-9_]*[a-z0-9]$/;
const UNITS = /_(seconds|bytes|ratio|tokens)$/;

export function assertMetricName(kind: MetricKind, name: string): void {
  if (!METRIC_NAME.test(name)) {
    throw new Error(`metric ${name}: names start with kaiju_ and are lower snake case`);
  }
  const total = name.endsWith("_total");
  if (kind === "counter" && !total) throw new Error(`metric ${name}: a counter ends in _total`);
  if (kind !== "counter" && total) throw new Error(`metric ${name}: only counters end in _total`);
  if (kind === "histogram" && !UNITS.test(name)) {
    throw new Error(`metric ${name}: a histogram names its unit (_seconds, _bytes, _tokens ...)`);
  }
}

export function assertLabelNames(metric: string, labels: readonly string[]): void {
  const seen = new Set<string>();
  for (const label of labels) {
    if (label === "team") {
      throw new Error(`metric ${metric}: the team label is added by the helper (team: true)`);
    }
    if (TARGET_LABELS.test(label)) {
      throw new Error(`metric ${metric}: label ${label} clashes with a Prometheus target label`);
    }
    if (DENIED.test(label)) {
      throw new Error(`metric ${metric}: label ${label} could carry personal data or free text`);
    }
    if (!(ALLOWED_LABELS as readonly string[]).includes(label)) {
      throw new Error(`metric ${metric}: label ${label} is not in the allowlist (naming.ts)`);
    }
    if (seen.has(label)) throw new Error(`metric ${metric}: label ${label} given twice`);
    seen.add(label);
  }
}

/** Identifiers, enums, route templates and catalog ids; never spaces or free text. */
const VALUE = /^[A-Za-z0-9_.:/{}*@+-]{1,128}$/;

export type LabelInput = string | number | boolean | undefined | null;

export function labelValue(value: LabelInput): string {
  if (value === undefined || value === null || value === "") return "none";
  const s = String(value);
  return VALUE.test(s) ? s : "invalid";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A team label is only ever an opaque uuid; anything else is left out. */
export function teamLabelValue(team: string | undefined): string | undefined {
  const t = team?.toLowerCase();
  return t !== undefined && UUID.test(t) ? t : undefined;
}
