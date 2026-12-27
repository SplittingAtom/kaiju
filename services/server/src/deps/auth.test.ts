import { describe, expect, it } from "vitest";
import { createAccountHelpers } from "./auth.js";

// KOBE-1109: the account helpers moved out of createServerDeps unchanged.
describe("createAccountHelpers", () => {
  const helpers = createAccountHelpers({} as never, {} as never, "setup-token-value");

  it("accepts only the exact setup token", () => {
    expect(helpers.isSetupToken("setup-token-value")).toBe(true);
    expect(helpers.isSetupToken("setup-token-valuf")).toBe(false);
    expect(helpers.isSetupToken("")).toBe(false);
    expect(helpers.isSetupToken(undefined)).toBe(false);
    expect(helpers.isSetupToken(42)).toBe(false);
  });
});
