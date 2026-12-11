import { describe, expect, it } from "vitest";
import { unhandledFailure } from "./errors.js";

describe("unhandledFailure (KOBE-967)", () => {
  it("answers a database switchover with 503 and Retry-After, so Pi retries the call", () => {
    const lost = Object.assign(new Error("terminating connection"), { code: "57P01" });
    expect(unhandledFailure(new Error("Failed query", { cause: lost }))).toEqual({
      status: 503,
      code: "database_unavailable",
      message: "The database is switching over; retry shortly.",
      retryAfterSeconds: 2,
    });
  });

  it("keeps 500 for anything else", () => {
    expect(unhandledFailure(new Error("boom"))).toEqual({
      status: 500,
      code: "internal_error",
      message: "Internal error.",
    });
  });
});
