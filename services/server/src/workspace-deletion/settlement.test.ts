import { describe, expect, it } from "vitest";
import { pickRevoker } from "./settlement.js";

describe("who the deletion revokes a break-glass grant as (KOBE-796, review g167 H1)", () => {
  const admins = ["c", "a", "b"];

  it("is the deletion's approver while they are an active site admin and not the subject", () => {
    expect(pickRevoker({ approver: "b", subject: null, admins })).toBe("b");
  });

  it("is another active site admin when the approver is the subject or no longer an admin", () => {
    expect(pickRevoker({ approver: "b", subject: "b", admins })).toBe("a");
    expect(pickRevoker({ approver: "z", subject: "a", admins })).toBe("b");
    expect(pickRevoker({ approver: null, subject: null, admins })).toBe("a");
  });

  it("is nobody when the only active site admin is the subject", () => {
    expect(pickRevoker({ approver: "a", subject: "a", admins: ["a"] })).toBeNull();
    expect(pickRevoker({ approver: "a", subject: null, admins: [] })).toBeNull();
  });
});
