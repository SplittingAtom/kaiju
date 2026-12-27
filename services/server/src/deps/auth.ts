import { createHash, timingSafeEqual } from "node:crypto";
import { accounts, siteRoles, users, type KaijuDatabase } from "@kaiju/db";
import type { ServerDepsOptions } from "../deps-options.js";
import { AuthAttemptAudit } from "../audit/attempts.js";
import { recordAudit } from "../audit/record.js";
import type { BackgroundTasks } from "../background.js";
import { createAuth, type KaijuAuth } from "../auth/auth.js";
import { createClientIpWatch, type ClientIpWatch } from "../auth/client-ip-watch.js";
import { createSignInThrottle, type SignInThrottle } from "../auth/sign-in-throttle.js";
import { logger } from "../logger.js";
import { SSO_OFF, ssoNet } from "../sso/settings.js";
import type { ServerDeps } from "./types.js";

export interface AuthParts {
  readonly auth: KaijuAuth;
  readonly authAttempts: AuthAttemptAudit;
  readonly signInThrottle: SignInThrottle;
  readonly clientIps: ClientIpWatch;
  readonly sso: ServerDeps["sso"];
}

/**
 * Sign-in (KOBE-1109: from createServerDeps, unchanged): the attempt audit, SSO, the throttle,
 * the client IP watch and Better Auth. SSO access mappings need the finished deps: `finished`
 * returns them once built.
 */
export function createAuthParts(
  options: ServerDepsOptions,
  db: KaijuDatabase["db"],
  background: BackgroundTasks,
  finished: () => ServerDeps | undefined,
): AuthParts {
  const authAttempts = new AuthAttemptAudit(db);
  authAttempts.start();
  const ssoSettings = options.sso?.settings ?? SSO_OFF;
  const sso: ServerDeps["sso"] = {
    settings: ssoSettings,
    net: ssoNet(ssoSettings, options.sso?.net, options.sso?.request),
    providers: {
      db,
      publicUrl: options.publicUrl,
      settings: ssoSettings,
      envelope: options.envelope,
    },
  };
  const signInThrottle = createSignInThrottle({ db });
  const clientIps = createClientIpWatch({ db, log: logger, background });
  const auth = createAuth({
    attempts: authAttempts,
    background,
    signInThrottle,
    clientIps,
    db,
    publicUrl: options.publicUrl,
    secret: options.authSecret,
    trustedProxies: options.trustedProxies,
    mailer: options.mailer,
    sso: {
      ...sso,
      afterChange: () => {
        const deps = finished();
        if (!deps) throw new Error("server deps not ready");
        return deps;
      },
    },
  });
  return { auth, authAttempts, signInThrottle, clientIps, sso };
}

const digest = (value: string): Buffer => createHash("sha256").update(value).digest();

export type AccountHelpers = Pick<
  ServerDeps,
  "createUserWithPassword" | "revokeAllSessions" | "isSetupToken"
>;

/** Account helpers on ServerDeps: create a password user, revoke sessions, check the setup token. */
export function createAccountHelpers(
  auth: KaijuAuth,
  db: KaijuDatabase["db"],
  setupToken: string,
): AccountHelpers {
  const setupDigest = digest(setupToken);
  return {
    async createUserWithPassword({ email, name, password }, { siteRole, recordSetup } = {}) {
      const ctx = await auth.$context;
      const hash = await ctx.password.hash(password);
      // One transaction: a failure can't leave a half-created user (e.g. an Owner without a role).
      return db.transaction(async (tx) => {
        const [user] = await tx
          .insert(users)
          // The setup Owner is the permanent break-glass identity (SSO10): a durable flag.
          .values({
            email: email.toLowerCase(),
            name,
            emailVerified: true,
            setupOwner: recordSetup === true,
          })
          .returning({ id: users.id });
        if (!user) throw new Error("user insert returned no row");
        await tx.insert(accounts).values({
          userId: user.id,
          accountId: user.id,
          providerId: "credential",
          password: hash,
        });
        if (siteRole) await tx.insert(siteRoles).values({ userId: user.id, role: siteRole });
        if (recordSetup) {
          await recordAudit(tx, {
            action: "identity.setup.completed",
            actor: { kind: "user", id: user.id },
            target: { ownerUserId: user.id },
          });
        }
        return { id: user.id };
      });
    },
    async revokeAllSessions(userId) {
      const ctx = await auth.$context;
      await ctx.internalAdapter.deleteUserSessions(userId);
    },
    isSetupToken(candidate) {
      return typeof candidate === "string" && timingSafeEqual(digest(candidate), setupDigest);
    },
  };
}
