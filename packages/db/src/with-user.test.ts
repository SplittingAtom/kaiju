import { describe, expect, it, vi } from "vitest";
import type { KaijuDb } from "./client.js";
import { withUser } from "./with-user.js";

describe("withUser (unit, KOBE-934)", () => {
  it("rejects a user id that is not a UUID before touching the database", async () => {
    const transaction = vi.fn();
    const db = { transaction } as unknown as KaijuDb;
    await expect(withUser(db, "not-a-uuid", async () => 1)).rejects.toThrow(/user id/i);
    await expect(withUser(db, "", async () => 1)).rejects.toThrow(/user id/i);
    await expect(withUser(db, "' OR true --", async () => 1)).rejects.toThrow(/user id/i);
    expect(transaction).not.toHaveBeenCalled();
  });
});
