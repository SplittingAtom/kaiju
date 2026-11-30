import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// KOBE-822: Kaiju's sign-in hooks throw `APIError` from "better-auth/api" (for example 403
// ACCOUNT_DEACTIVATED). The passkey plugin re-throws only errors that are `instanceof` its own
// `APIError` from "@better-auth/core/error" and turns anything else into 400
// AUTHENTICATION_FAILED. When the lockfile holds two copies of @better-auth/core (it did after a
// jose bump left better-auth on one jose version and the passkey plugin's peer set on another),
// the classes differ and the status a deactivated user sees changes. The sign-in is still refused,
// but the clear reason is lost. jose is pinned for the whole graph by an override in
// pnpm-workspace.yaml; for another shared peer, dedupe it (`pnpm update -r --depth 100 <dep>`)
// when this fails.
const coreErrorFrom = (pkg: string): string => {
  const entry = fileURLToPath(import.meta.resolve(pkg));
  return realpathSync(createRequire(entry).resolve("@better-auth/core/error"));
};

describe("better-auth packages", () => {
  it("share one @better-auth/core, so plugins keep Kaiju's APIError statuses", () => {
    expect(coreErrorFrom("@better-auth/passkey")).toBe(coreErrorFrom("better-auth"));
  });
});
