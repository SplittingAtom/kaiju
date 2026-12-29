import { createMiddleware } from "hono/factory";
import {
  REQUIRE_SSO_KEY,
  eq,
  sessions,
  sessionSsoContexts,
  siteRoles,
  siteSettings,
  sql,
  ssoProviders,
  users,
  type KaijuDb,
  type TeamState,
} from "@kaiju/db";
import type { SiteRole } from "../authz/permissions.js";
import type { ServerDeps } from "../deps.js";
import {
  DELEGATED_SESSION_PREFIX,
  delegationOf,
  type Delegation,
} from "../kaiju-mcp/delegation.js";
import { delegationBacking } from "../kaiju-mcp/delegation-live.js";
import { storedSettingInForce } from "../sso/required.js";
import { hasLocalPassword } from "./reset-links.js";

export type { SiteRole } from "../authz/permissions.js";

export interface SessionUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly twoFactorEnabled: boolean;
}

export interface AuthVariables {
  user: SessionUser;
  /** The Better Auth session row id (the active team hangs off it, spec D9). */
  sessionId: string;
  siteRole: SiteRole;
}

export const REQUIRE_TWO_FACTOR = "require_2fa";

/** The session's active team (spec D9) with its state, as `requireTeam` reads it. */
export interface SessionActiveTeam {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly state: TeamState;
}

/** Per request: the cookie session's active team as read with its account (null: none set). */
const activeTeams = new WeakMap<
  Request,
  { readonly sessionId: string; readonly team: SessionActiveTeam | null }
>();

/**
 * The active team of `sessionId` as this request's session check read it; undefined when it
 * read none (a delegated call, or another session), and the caller reads it itself.
 */
export function sessionActiveTeamOf(
  req: Request,
  sessionId: string,
): SessionActiveTeam | null | undefined {
  const found = activeTeams.get(req);
  return found?.sessionId === sessionId ? found.team : undefined;
}

const TWO_FACTOR_ENROLLMENT_REQUIRED = {
  code: "two_factor_enrollment_required",
  message: "This site requires two-factor authentication.",
} as const;

/** An SSO session whose sign-in did not prove MFA, on a site that requires 2FA (SSO7). */
const SSO_MFA_MISSING = {
  code: "mfa_missing",
  message:
    "Your organization's sign-in did not include multi-factor authentication, which this site requires. Sign out and sign in again with multi-factor authentication, or ask your administrator about Conditional Access.",
} as const;

export async function readRequireTwoFactor(deps: ServerDeps): Promise<boolean> {
  return readRequireTwoFactorIn(deps.database.db);
}

/** The site's `require_2fa` setting, for code that has only the database (the SSO plugin). */
export async function readRequireTwoFactorIn(db: KaijuDb): Promise<boolean> {
  const [row] = await db
    .select({ value: siteSettings.value })
    .from(siteSettings)
    .where(eq(siteSettings.key, REQUIRE_TWO_FACTOR));
  return row?.value === "true";
}

/** The one body every unauthenticated refusal carries. */
const UNAUTHENTICATED = { code: "unauthenticated", message: "Sign in to continue." } as const;

type Refusal =
  | { readonly status: 401; readonly body: typeof UNAUTHENTICATED }
  | {
      readonly status: 403;
      readonly body: typeof TWO_FACTOR_ENROLLMENT_REQUIRED | typeof SSO_MFA_MISSING;
    };

type SessionOutcome =
  | {
      readonly ok: true;
      readonly user: SessionUser;
      readonly sessionId: string;
      readonly siteRole: SiteRole;
      /** A cookie session's active team, read with its account (KOBE-1154); absent: not read. */
      readonly activeTeam?: SessionActiveTeam | null;
    }
  | ({ readonly ok: false } & Refusal);

const unauthenticated = { ok: false, status: 401, body: UNAUTHENTICATED } as const;

/**
 * The site requires 2FA and this session lacks it: enrolment for a person who can still enrol,
 * else the IdP's missing MFA (SSO7; review I2 for the delegated path).
 */
function twoFactorRefusal(canEnrol: boolean): SessionOutcome {
  return {
    ok: false,
    status: 403,
    body: canEnrol ? TWO_FACTOR_ENROLLMENT_REQUIRED : SSO_MFA_MISSING,
  };
}

/**
 * A Kaiju MCP admin tool's in-process call (KOBE-619, KA1): the person of the run, re-read here
 * exactly like a session's user (deactivation, site role, the site's 2FA requirement). Only the
 * executor can mint one (`kaiju-mcp/delegation.ts`); nothing on the wire can.
 */
async function delegatedSession(deps: ServerDeps, delegation: Delegation): Promise<SessionOutcome> {
  const db = deps.database.db;
  const [person] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      twoFactorEnabled: users.twoFactorEnabled,
      deactivatedAt: users.deactivatedAt,
      role: siteRoles.role,
    })
    .from(users)
    .leftJoin(siteRoles, eq(siteRoles.userId, users.id))
    .where(eq(users.id, delegation.userId));
  if (!person || person.deactivatedAt !== null) return unauthenticated;
  // The run is still active and the person's sign-in from its start still live (review M1); and,
  // in the same query, whether such a session passed 2FA as a cookie request would (KOBE-629,
  // review L1): local by enrolled TOTP, SSO only by its own MFA proof.
  const backing = await delegationBacking(db, delegation, {
    ssoEnabled: deps.sso.settings.enabled,
  });
  if (!backing.backed) return unauthenticated;
  if ((await readRequireTwoFactor(deps)) && !backing.withMfaProof) {
    return twoFactorRefusal(!person.twoFactorEnabled && (await hasLocalPassword(db, person.id)));
  }
  return {
    ok: true,
    user: {
      id: person.id,
      email: person.email,
      name: person.name,
      twoFactorEnabled: person.twoFactorEnabled,
    },
    sessionId: `${DELEGATED_SESSION_PREFIX}${delegation.runId}`,
    siteRole: person.role ?? null,
  };
}

/** A browser request's Better Auth session, re-checked against Postgres. */
async function cookieSession(deps: ServerDeps, headers: Headers): Promise<SessionOutcome> {
  const session = await deps.auth.api.getSession({ headers });
  if (!session) return unauthenticated;
  // Re-read per request: a deactivation or role change applies to the very next request. The
  // session's SSO context (if any) comes along: the kill switch and max_session_hours (§9).
  const [account] = await deps.database.db
    .select({
      deactivatedAt: users.deactivatedAt,
      role: siteRoles.role,
      ssoProviderId: sessionSsoContexts.providerId,
      ssoMfaSatisfied: sessionSsoContexts.mfaSatisfied,
      maxSessionHours: ssoProviders.maxSessionHours,
      // KOBE-775: the provider is still on and the person still linked to it. Turning a provider
      // off or unlinking ends its sessions, but a sign-in finishing just after that would not.
      ssoProviderEnabled: ssoProviders.enabled,
      ssoLinked: sql<boolean>`EXISTS (SELECT 1 FROM sso_identities i
        WHERE i.provider_id = ${sessionSsoContexts.providerId} AND i.user_id = ${users.id})`,
      // Site settings in the same round trip (review L1): no extra query per request.
      requireTwoFactor: sql<boolean>`coalesce((SELECT s.value = 'true' FROM site_settings s
        WHERE s.key = ${REQUIRE_TWO_FACTOR}), false)`,
      requireSso: sql<boolean>`coalesce((SELECT s.value = 'true' FROM site_settings s
        WHERE s.key = ${REQUIRE_SSO_KEY}), false)`,
      // KOBE-1154: the session's active team in the same round trip, for `requireTeam` (which
      // re-verifies membership under that team's RLS as before).
      activeTeam: sql<SessionActiveTeam | null>`(SELECT json_build_object(
          'id', t.id, 'slug', t.slug, 'name', t.name, 'state', t.state)
        -- team-walker-ok: the session's one active team; requireTeam checks its state.
        FROM session_active_teams a JOIN teams t ON t.id = a.team_id
        WHERE a.session_id = ${session.session.id})`,
    })
    .from(users)
    .leftJoin(siteRoles, eq(siteRoles.userId, users.id))
    .leftJoin(sessionSsoContexts, eq(sessionSsoContexts.sessionId, session.session.id))
    .leftJoin(ssoProviders, eq(ssoProviders.id, sessionSsoContexts.providerId))
    .where(eq(users.id, session.user.id));
  if (!account || account.deactivatedAt !== null) {
    // Sessions are deleted on deactivation; this catches anything that slipped through.
    await deps.revokeAllSessions(session.user.id);
    return unauthenticated;
  }
  if (account.ssoProviderId !== null) {
    // auth.sso.enabled: false refuses every SSO session; local sessions are the break-glass
    // path (review finding 6). Start-up deletes them as well (`endSsoSessionsWhenOff`).
    if (!deps.sso.settings.enabled) return unauthenticated;
    if (account.ssoProviderEnabled !== true || !account.ssoLinked) {
      await deps.database.db.delete(sessions).where(eq(sessions.id, session.session.id));
      return unauthenticated;
    }
    // max_session_hours counts from the sign-in, whatever Better Auth's refresh did to the
    // expiry (review finding 9a).
    const hours = account.maxSessionHours;
    const started = new Date(session.session.createdAt).getTime();
    if (hours !== null && Date.now() - started >= hours * 3_600_000) {
      await deps.database.db.delete(sessions).where(eq(sessions.id, session.session.id));
      return unauthenticated;
    }
  } else if (
    account.requireSso &&
    (await storedSettingInForce(deps.database.db, deps.sso.settings))
  ) {
    // KOBE-774: the Site requires single sign-on, so a session not signed in through a provider
    // ends at its next check (turning the setting on already ended those that existed then).
    await deps.database.db.delete(sessions).where(eq(sessions.id, session.session.id));
    return unauthenticated;
  }
  const user: SessionUser = {
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
    twoFactorEnabled: session.user.twoFactorEnabled === true,
  };
  if (account.requireTwoFactor) {
    // An SSO session counts only by its own sign-in's MFA proof (§8, SSO3): a Kaiju TOTP factor
    // never stands in for it, and it is never sent to TOTP enrolment (SSO7). A local session
    // needs the enrolled factor, which its sign-in had to pass.
    const sso = account.ssoProviderId !== null;
    if (sso ? account.ssoMfaSatisfied !== true : !user.twoFactorEnabled) {
      return twoFactorRefusal(!sso);
    }
  }
  return {
    ok: true,
    user,
    sessionId: session.session.id,
    siteRole: account.role ?? null,
    activeTeam: account.activeTeam ?? null,
  };
}

/**
 * Requires a live Better Auth session (looked up in Postgres on every request, so revocation is
 * immediate) and, when the site requires 2FA, an enrolled TOTP factor (local sessions) or an IdP
 * MFA proof (SSO sessions, `session_sso_contexts.mfa_satisfied`). Enrollment itself goes through
 * /api/auth/two-factor/*, which this middleware does not guard; auth.ts refuses it from an SSO
 * session without MFA proof. A Kaiju MCP admin tool's delegated call passes the same checks.
 */
export function requireSession(deps: ServerDeps) {
  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    const delegation = delegationOf(c);
    const outcome =
      delegation !== undefined
        ? await delegatedSession(deps, delegation)
        : await cookieSession(deps, c.req.raw.headers);
    if (!outcome.ok) return c.json(outcome.body, outcome.status);
    c.set("user", outcome.user);
    c.set("sessionId", outcome.sessionId);
    c.set("siteRole", outcome.siteRole);
    if (outcome.activeTeam !== undefined) {
      activeTeams.set(c.req.raw, { sessionId: outcome.sessionId, team: outcome.activeTeam });
    }
    await next();
  });
}
