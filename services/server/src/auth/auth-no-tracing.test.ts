import { describe, expect, it } from "vitest";
import { createAuth, type AuthOptions } from "./auth.js";

// KOBE-859 review M1: better-auth's own spans record exceptions with their message, and a failed
// adapter query's message carries the SQL parameters (emails, session tokens). Kaiju turns them
// off; the telemetry content guard scrubs exception events as a second line.
describe("createAuth", () => {
  it("turns better-auth's own OpenTelemetry spans off", () => {
    const auth = createAuth({
      db: {},
      publicUrl: "https://kaiju.example.test",
      secret: "x".repeat(32),
      trustedProxies: [],
      mailer: {},
      attempts: {},
      background: {},
      signInThrottle: {},
    } as unknown as AuthOptions);
    expect(auth.options.experimental?.instrumentation?.enabled).toBe(false);
  });
});
