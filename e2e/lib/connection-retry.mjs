// Retry with backoff for gate harness steps whose request never reached the server (KOBE-980:
// Gate 4's U1 invite failed once with "TypeError: fetch failed" in the merge queue). Only
// connection errors are retried: an HTTP answer, whatever its status, is returned as it is.
// e2e/gate4/stories.sh pastes this file (without `export`) into the in-pod client; the node test
// beside it imports it.

const CONNECTION_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ENOTFOUND",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
]);

/** True for undici's "fetch failed" and for socket errors by code, here or in the cause chain. */
export function isConnectionError(err) {
  for (let e = err, depth = 0; e && depth < 5; e = e.cause, depth += 1) {
    if (e instanceof TypeError && e.message === "fetch failed") return true;
    if (typeof e.code === "string" && CONNECTION_CODES.has(e.code)) return true;
  }
  return false;
}

/** Runs `fn`, retrying it on a connection error up to `attempts` times in all, backing off. */
export async function withConnectionRetry(fn, { attempts = 4, baseMs = 1000, sleep } = {}) {
  const wait = sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= attempts || !isConnectionError(err)) throw err;
      await wait(baseMs * 2 ** (attempt - 1));
    }
  }
}
