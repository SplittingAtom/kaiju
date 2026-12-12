// node --test e2e/lib/connection-retry.test.mjs (KOBE-980)
import assert from "node:assert/strict";
import { test } from "node:test";
import { isConnectionError, withConnectionRetry } from "./connection-retry.mjs";

const fetchFailed = (code) =>
  Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(code), { code }) });

test("connection errors are recognised, other errors are not", () => {
  assert.equal(isConnectionError(fetchFailed("ECONNRESET")), true);
  assert.equal(isConnectionError(Object.assign(new Error("x"), { code: "ECONNREFUSED" })), true);
  assert.equal(isConnectionError(new TypeError("Cannot read properties of undefined")), false);
  assert.equal(isConnectionError(new Error("HTTP 500")), false);
  assert.equal(isConnectionError(undefined), false);
});

test("a connection error is retried with growing waits until it succeeds", async () => {
  const waits = [];
  let calls = 0;
  const result = await withConnectionRetry(
    async () => {
      calls += 1;
      if (calls < 3) throw fetchFailed("ECONNRESET");
      return "ok";
    },
    { sleep: async (ms) => void waits.push(ms) },
  );
  assert.equal(result, "ok");
  assert.equal(calls, 3);
  assert.deepEqual(waits, [1000, 2000]);
});

test("it gives up after the last attempt with the connection error", async () => {
  let calls = 0;
  await assert.rejects(
    withConnectionRetry(
      async () => {
        calls += 1;
        throw fetchFailed("ECONNREFUSED");
      },
      { attempts: 3, sleep: async () => {} },
    ),
    /fetch failed/,
  );
  assert.equal(calls, 3);
});

test("any other error is thrown at once", async () => {
  let calls = 0;
  await assert.rejects(
    withConnectionRetry(
      async () => {
        calls += 1;
        throw new Error("boom");
      },
      { sleep: async () => {} },
    ),
    /boom/,
  );
  assert.equal(calls, 1);
});
