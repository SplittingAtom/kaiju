/**
 * Tables a fresh install already has rows in, because a migration seeds them. `kaiju restore`
 * accepts these rows on a fresh target and replaces them with the backup's (inside the restore
 * transaction), instead of refusing the target as "already has data". Everything else must be
 * empty. Add a table here only with the migration that seeds it. Rows the server writes when it
 * starts are listed with their own condition in `@kaiju/db` STARTUP_SEEDED_ROWS (KOBE-422).
 */
export const SEEDED_TABLES: Readonly<Record<string, string>> = {
  egress_domains:
    "egress presets seeded by migration 0027_egress_rls (KOBE-38); the backup carries the site's own ceiling",
  site_model_limits:
    "the site budget and default request rate seeded by migration 0046_budgets_rls (KOBE-42); the backup carries the site's own",
  site_skill_settings:
    "the Registry settings row seeded by migration 0133_skill_registry_rls (KOBE-311); the backup carries the site's own",
  registry_tags:
    "the code-defined Default system tag seeded by migration 0133_skill_registry_rls (KOBE-311); the backup carries it with its original id, which registry_skill_tags reference",
  skill_repos:
    "the Site Skills Repo seeded by migration 0343_skills_repos (KOBE-1188); the backup carries the site's own address and token",
  model_gateway_state:
    "the gateway sync's progress row seeded by migration 0040_models_rls (KOBE-40); the backup carries the site's own",
};

export function isSeeded(table: string): boolean {
  return Object.hasOwn(SEEDED_TABLES, table);
}
