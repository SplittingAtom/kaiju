const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

/** Quotes a Postgres role or table name, accepting only simple lowercase identifiers. */
export function quoteIdent(name: string): string {
  if (!IDENTIFIER.test(name)) {
    throw new Error(
      `Invalid role or table name "${name}": use lowercase letters, digits and _ (max 63)`,
    );
  }
  return `"${name}"`;
}

/** The app role names the chart and the test lanes use: `kobe_app`, `kaiju_app_<hex>[_<lane>]`. */
const PREFIXED_APP_ROLE = /^(kaiju|kobe)_app(?=$|_)/;

/**
 * The Skills QuickSetup role of an app role (KOBE-1092): NOLOGIN, granted only the tables of the
 * KOBE-993 exception (`tenancy/quick-setup-role.ts`); `withQuickSetupTeam()` switches to it with
 * `SET LOCAL ROLE`. `kobe_app` → `kobe_quick_setup` (a test lane's `kaiju_app_<hex>_<lane>` →
 * `kaiju_quick_setup_<hex>_<lane>`, still a lane object); any other name gets `_quick_setup`.
 */
export function quickSetupRoleFor(appRole: string): string {
  quoteIdent(appRole);
  const name = PREFIXED_APP_ROLE.test(appRole)
    ? appRole.replace(PREFIXED_APP_ROLE, "$1_quick_setup")
    : `${appRole}_quick_setup`;
  quoteIdent(name);
  return name;
}
