import { describe, expect, it, vi } from "vitest";
import {
  CommitOutcomeUnknownError,
  DatabaseConnectionLostError,
  IdleInTransactionTimeoutError,
} from "./client.js";
import { isTransientDbError, retryTransient } from "./failover.js";

const coded = (code: string, message = "x") => Object.assign(new Error(message), { code });
/** drizzle 0.45 wraps a failed statement: the driver's error is its `cause`. */
const wrapped = (cause: unknown) => new Error("Failed query: insert ...", { cause });

describe("isTransientDbError (KOBE-967)", () => {
  it.each([
    "57P01", // admin_shutdown: the primary is stopping for a switchover
    "57P02", // crash_shutdown
    "57P03", // cannot_connect_now: starting up or promoting
    "25006", // read_only_sql_transaction: reached a standby during the switch
    "08000",
    "08003",
    "08006",
    "08001",
    "08004",
    "53300", // too_many_connections: the new primary while every pool reconnects at once
    "ECONNREFUSED",
    "ECONNRESET",
    "ETIMEDOUT",
    "EHOSTUNREACH",
    "EPIPE",
  ])("is transient: %s", (code) => {
    expect(isTransientDbError(coded(code))).toBe(true);
    expect(isTransientDbError(wrapped(coded(code)))).toBe(true);
  });

  it("is transient: node-postgres' own lost-connection and connect-timeout errors", () => {
    expect(isTransientDbError(new Error("Connection terminated unexpectedly"))).toBe(true);
    expect(isTransientDbError(new Error("Connection terminated"))).toBe(true);
    expect(
      isTransientDbError(
        new Error("Client has encountered a connection error and is not queryable"),
      ),
    ).toBe(true);
    expect(isTransientDbError(new Error("timeout exceeded when trying to connect"))).toBe(true);
    expect(
      isTransientDbError(new DatabaseConnectionLostError("lost", coded("57P01"))),
    ).toBe(true);
  });

  it.each(["23505", "40001", "40P01", "57014", "42501", "28P01", "P0001"])(
    "is not transient: %s (the statement itself failed)",
    (code) => {
      expect(isTransientDbError(coded(code))).toBe(false);
      expect(isTransientDbError(wrapped(coded(code)))).toBe(false);
    },
  );

  it("is not transient: an idle-in-transaction cut (the caller's own fault) or plain errors", () => {
    expect(isTransientDbError(new IdleInTransactionTimeoutError(coded("25P03")))).toBe(false);
    expect(isTransientDbError(new Error("boom"))).toBe(false);
    expect(isTransientDbError(undefined)).toBe(false);
    expect(isTransientDbError("57P01")).toBe(false);
  });

  it("is never transient when the COMMIT's outcome is unknown, however it is wrapped", () => {
    const unknown = new CommitOutcomeUnknownError(coded("57P01"));
    expect(isTransientDbError(unknown)).toBe(false);
    expect(isTransientDbError(wrapped(unknown))).toBe(false);
  });
});

describe("retryTransient (KOBE-967)", () => {
  const noSleep = (_ms: number) => Promise.resolve();

  it("retries a transient failure and returns the later result", async () => {
    const fn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(coded("57P01"))
      .mockRejectedValueOnce(wrapped(coded("25006")))
      .mockResolvedValue("ok");
    const onRetry = vi.fn();
    await expect(retryTransient(fn, { sleep: noSleep, onRetry })).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(3);
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it("gives up after its delays and throws the last error", async () => {
    const last = coded("57P03", "still starting");
    const fn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(coded("57P01"))
      .mockRejectedValue(last);
    const sleep = vi.fn((_ms: number) => Promise.resolve());
    await expect(retryTransient(fn, { sleep, delaysMs: [1, 2] })).rejects.toBe(last);
    expect(fn).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1, 2]);
  });

  it("never retries a commit whose outcome is unknown (it may have committed)", async () => {
    const unknown = wrapped(new CommitOutcomeUnknownError(coded("57P01")));
    const fn = vi.fn<() => Promise<string>>().mockRejectedValue(unknown);
    await expect(retryTransient(fn, { sleep: noSleep })).rejects.toBe(unknown);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("never retries a non-transient failure", async () => {
    const dup = coded("23505");
    const fn = vi.fn<() => Promise<string>>().mockRejectedValue(dup);
    await expect(retryTransient(fn, { sleep: noSleep })).rejects.toBe(dup);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("by default waits about 5 s in all before giving up", async () => {
    const sleep = vi.fn((_ms: number) => Promise.resolve());
    const fn = vi.fn<() => Promise<string>>().mockRejectedValue(coded("57P01"));
    await expect(retryTransient(fn, { sleep })).rejects.toMatchObject({ code: "57P01" });
    const total = sleep.mock.calls.reduce((n, c) => n + (c[0]), 0);
    expect(total).toBeGreaterThanOrEqual(4_000);
    expect(total).toBeLessThanOrEqual(6_000);
  });
});
