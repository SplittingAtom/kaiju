import { describe, expect, it } from "vitest";
import { quickSetupRoleFor, quoteIdent } from "./roles.js";

describe("quoteIdent", () => {
  it("quotes a plain role name", () => {
    expect(quoteIdent("kobe_app")).toBe('"kobe_app"');
  });

  it("rejects names that are not simple identifiers", () => {
    expect(() => quoteIdent('kaiju"; DROP TABLE teams; --')).toThrow(/role/i);
    expect(() => quoteIdent("")).toThrow(/role/i);
    expect(() => quoteIdent("a".repeat(64))).toThrow(/role/i);
  });
});

describe("quickSetupRoleFor (KOBE-1092)", () => {
  it("names the QuickSetup role after the app role", () => {
    expect(quickSetupRoleFor("kobe_app")).toBe("kobe_quick_setup");
    // Test lanes: the role stays a lane object (`kaiju_<kind>_<hex>_<lane>`).
    expect(quickSetupRoleFor("kaiju_app_0a1b2c3d_wt1092")).toBe(
      "kaiju_quick_setup_0a1b2c3d_wt1092",
    );
    expect(quickSetupRoleFor("myapp")).toBe("myapp_quick_setup");
  });

  it("refuses an app role whose QuickSetup role name would not fit", () => {
    expect(() => quickSetupRoleFor("a".repeat(55))).toThrow(/role/i);
    expect(() => quickSetupRoleFor('x"y')).toThrow(/role/i);
  });
});
