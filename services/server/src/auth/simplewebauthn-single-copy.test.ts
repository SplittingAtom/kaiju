import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// KOBE-1063: Kaiju reads the WebAuthn user-verification flag (webauthn-flags.ts) with the
// helpers of @simplewebauthn/server, and @better-auth/passkey verifies the ceremonies with its own
// dependency on the same package. Two copies meant two WebAuthn verifiers in the image, each to
// patch separately. The server's direct pin follows the version the passkey plugin resolves; when
// this fails after a bump, move the pin in services/server/package.json to the plugin's version
// (or wait for better-auth to move) instead of letting a second copy in.

// The package's own folder: import (ESM) and require (CJS) resolve to different entry files.
const ROOT = "/@simplewebauthn/server/";
const packageRoot = (file: string): string => {
  const real = realpathSync(file);
  return real.slice(0, real.lastIndexOf(ROOT) + ROOT.length);
};

const helpersFrom = (pkg: string): string => {
  const entry = fileURLToPath(import.meta.resolve(pkg));
  return packageRoot(createRequire(entry).resolve("@simplewebauthn/server/helpers"));
};

const lockfile = new URL("../../../../pnpm-lock.yaml", import.meta.url);

describe("@simplewebauthn/server", () => {
  it("is the copy the passkey plugin uses", () => {
    const own = packageRoot(fileURLToPath(import.meta.resolve("@simplewebauthn/server/helpers")));
    expect(own).toBe(helpersFrom("@better-auth/passkey"));
  });

  it("has one version in the lockfile", () => {
    const versions = new Set(
      [
        ...readFileSync(lockfile, "utf8").matchAll(/^ {2}'@simplewebauthn\/server@([^']+)':$/gm),
      ].map((m) => m[1]),
    );
    expect([...versions]).toHaveLength(1);
  });
});
