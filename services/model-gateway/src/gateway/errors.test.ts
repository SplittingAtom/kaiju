import { CommitOutcomeUnknownError } from "@kaiju/db";
import { describe, expect, it } from "vitest";
import { unhandledFailure } from "./errors.js";

const lost = () => Object.assign(new Error("terminating connection"), { code: "57P01" });
const UNKNOWN = {
  status: 500,
  code: "database_outcome_unknown",
  message: "The database connection was lost after this call may have been recorded.",
};

describe("unhandledFailure (KOBE-967)", () => {
  it("answers a switchover with 503 and Retry-After when nothing may have committed", () => {
    expect(unhandledFailure(new Error("Failed query", { cause: lost() }), false)).toEqual({
      status: 503,
      code: "database_unavailable",
      message: "The database is switching over; retry shortly.",
      retryAfterSeconds: 2,
    });
  });

  it("never invites a retry (500, which Pi does not retry) once a write may have committed", () => {
    expect(unhandledFailure(new Error("Failed query", { cause: lost() }), true)).toEqual(UNKNOWN);
    // Outside a tracking scope nothing is proven.
    expect(unhandledFailure(lost(), undefined)).toEqual(UNKNOWN);
    expect(unhandledFailure(new CommitOutcomeUnknownError(lost()), false)).toEqual(UNKNOWN);
  });

  it("keeps 500 for anything else", () => {
    expect(unhandledFailure(new Error("boom"), false)).toEqual({
      status: 500,
      code: "internal_error",
      message: "Internal error.",
    });
  });
});
