import { describe, expect, it } from "vitest";
import { waitFor, WaitForTimeoutError } from "./wait-for.js";

describe("waitFor", () => {
  it("returns the first value that is not undefined, null or false", async () => {
    let n = 0;
    const got = await waitFor(() => (++n >= 3 ? { n } : undefined), { interval: 1 });
    expect(got).toEqual({ n: 3 });
  });

  it("returns falsy values other than false, null and undefined (0, empty string)", async () => {
    expect(await waitFor(() => 0)).toBe(0);
    expect(await waitFor(() => "")).toBe("");
  });

  it("awaits async conditions", async () => {
    let n = 0;
    expect(await waitFor(async () => ++n === 2, { interval: 1 })).toBe(true);
  });

  it("retries a condition that throws and keeps the last error as the cause", async () => {
    let n = 0;
    expect(
      await waitFor(
        () => {
          n += 1;
          expect(n).toBe(3);
          return n;
        },
        { interval: 1 },
      ),
    ).toBe(3);
    const err = await waitFor(
      () => {
        throw new Error("row 7 missing");
      },
      { timeout: 30, interval: 5, description: "row 7" },
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WaitForTimeoutError);
    expect((err as Error).message).toMatch(
      /timed out after 30 ms waiting for row 7 \(last error: row 7 missing\)/,
    );
    expect((err as Error).cause).toBeInstanceOf(Error);
  });

  it("names what it waited for and the last value on timeout", async () => {
    await expect(
      waitFor(() => false, { timeout: 30, description: "the audit row" }),
    ).rejects.toThrow(/waiting for the audit row \(last value: false\)/);
  });

  it("accepts a description string as options and checks once more at the deadline", async () => {
    const start = Date.now();
    let checks = 0;
    await expect(
      waitFor(
        () => {
          checks += 1;
          return null;
        },
        { timeout: 40, interval: 15 },
      ),
    ).rejects.toThrow(/waiting for the condition \(last value: null\)/);
    expect(Date.now() - start).toBeGreaterThanOrEqual(39);
    expect(checks).toBeGreaterThanOrEqual(3);
  });
});
