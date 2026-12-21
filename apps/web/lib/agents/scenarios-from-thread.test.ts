import { describe, expect, it, vi } from "vitest";
import type { ApiResult } from "../api/client";
import { untilMessageStored } from "./scenarios-api";

/**
 * Save as scenario right after an answer shows (KOBE-1037 browser spec): the test chat's entries
 * are stored only once the sandbox's run has ended, so the first ask can find no message yet.
 */
const notYet: ApiResult<string> = {
  ok: false,
  error: { status: 404, code: "message_not_found", message: "not yet" },
};
const found: ApiResult<string> = { ok: true, status: 200, data: "scenario" };

describe("untilMessageStored", () => {
  it("asks again while the message is not stored yet", async () => {
    const ask = vi
      .fn()
      .mockResolvedValueOnce(notYet)
      .mockResolvedValueOnce(notYet)
      .mockResolvedValue(found);
    const wait = vi.fn().mockResolvedValue(undefined);
    expect(await untilMessageStored(ask, { tries: 5, wait })).toEqual(found);
    expect(ask).toHaveBeenCalledTimes(3);
    expect(wait).toHaveBeenCalledTimes(2);
  });

  it("gives the last refusal after its tries", async () => {
    const ask = vi.fn().mockResolvedValue(notYet);
    const wait = vi.fn().mockResolvedValue(undefined);
    expect(await untilMessageStored(ask, { tries: 3, wait })).toEqual(notYet);
    expect(ask).toHaveBeenCalledTimes(3);
  });

  it("does not ask again for any other answer", async () => {
    const refused: ApiResult<string> = {
      ok: false,
      error: { status: 403, code: "forbidden", message: "no" },
    };
    const ask = vi.fn().mockResolvedValue(refused);
    expect(await untilMessageStored(ask, { tries: 3, wait: vi.fn() })).toEqual(refused);
    expect(ask).toHaveBeenCalledTimes(1);
  });
});
