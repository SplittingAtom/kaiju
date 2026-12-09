export type Privilege = "SELECT" | "INSERT" | "UPDATE" | "DELETE";

/** Team tables: full DML for the app role; RLS confines it to the active team. */
export const TEAM_TABLE_PRIVILEGES: readonly Privilege[] = ["SELECT", "INSERT", "UPDATE", "DELETE"];

/** User tables (KOBE-934): full DML for the app role; RLS confines it to the member set by withUser. */
export const USER_TABLE_PRIVILEGES: readonly Privilege[] = ["SELECT", "INSERT", "UPDATE", "DELETE"];

/** Full DML on a site-wide table (only for tables with no team data behind a cascade). */
export const ALL_PRIVILEGES: readonly Privilege[] = ["SELECT", "INSERT", "UPDATE", "DELETE"];

/**
 * One domain's slice of the tenancy registry. Each spec area owns one file in this directory so
 * parallel tickets add tables without touching each other's lists; `../tenancy.ts` combines them.
 */
export interface TenancyDomain<
  Team extends string,
  SiteWide extends string,
  User extends string = never,
> {
  /** Team tables (`team_id uuid NOT NULL`, ENABLE + FORCE RLS, team policy). */
  readonly team: readonly Team[];
  /**
   * User tables (KOBE-934, CLAUDE.md non-negotiables, user-approved 2026-12-09): one member's own
   * rows, `user_id uuid NOT NULL`, ENABLE + FORCE RLS, the canonical `user_isolation` policy on
   * `kaiju.user_id` (set by `withUser()` only), never visible to another member or any admin. Full
   * DML for the app role, confined by RLS. Every user table needs a fixture in
   * `testing/user-probe-fixtures.ts`. Rare by design: add one only with the owner's approval.
   */
  readonly user?: readonly User[];
  /** Site-wide tables (spec §5.4 †): not team-owned, no team RLS. */
  readonly siteWide: readonly SiteWide[];
  /** App-role privileges on site-wide tables, least privilege. A table missing here gets none. */
  readonly grants: Readonly<Partial<Record<SiteWide, readonly Privilege[]>>>;
  /** Site-wide tables allowed to carry `team_id` or a foreign key to `teams`, with a reason. */
  readonly teamReferencing: Readonly<Partial<Record<SiteWide, string>>>;
  /**
   * Column-level privileges on site-wide tables, on top of `grants` (e.g. the audit log's
   * erasable columns, KOBE-17). Keep these rare and give the reason next to them.
   */
  readonly columnGrants?: Readonly<Partial<Record<SiteWide, ColumnGrants>>>;
}

/** Privilege → the columns it is granted on. */
export type ColumnGrants = Readonly<Partial<Record<"UPDATE", readonly string[]>>>;

/** Identity helper that keeps each domain's table names as literal types. */
export function defineDomain<
  const Team extends string,
  const SiteWide extends string,
  const User extends string = never,
>(domain: TenancyDomain<Team, SiteWide, User>): TenancyDomain<Team, SiteWide, User> {
  return domain;
}
