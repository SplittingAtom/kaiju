import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkBudget, parseBaseline, toBaseline } from "./budget.ts";

const KB = 1024;

describe("checkBudget", () => {
  const baseline = { "/": 100 * KB, "/sign-in": 50 * KB };

  it("passes routes within 5 % of the baseline, and smaller ones", () => {
    const r = checkBudget(baseline, { "/": { rawBytes: 1, gzipBytes: 105 * KB } }, 0.05);
    assert.equal(r.ok, true);
    assert.deepEqual(r.over, []);
  });

  it("fails a route more than 5 % over its baseline", () => {
    const r = checkBudget(
      baseline,
      {
        "/": { rawBytes: 1, gzipBytes: 106 * KB },
        "/sign-in": { rawBytes: 1, gzipBytes: 40 * KB },
      },
      0.05,
    );
    assert.equal(r.ok, false);
    assert.deepEqual(
      r.over.map((o) => o.route),
      ["/"],
    );
    assert.deepEqual(
      r.shrunk.map((o) => o.route),
      ["/sign-in"],
    );
  });

  it("holds a new route to the largest recorded route", () => {
    const small = checkBudget(baseline, { "/new": { rawBytes: 1, gzipBytes: 104 * KB } }, 0.05);
    assert.equal(small.ok, true);
    assert.deepEqual(small.added, ["/new"]);
    const big = checkBudget(baseline, { "/new": { rawBytes: 1, gzipBytes: 120 * KB } }, 0.05);
    assert.equal(big.ok, false);
    assert.equal(big.over[0]?.baseline, 100 * KB);
  });

  it("fails a route whose gzip size could not be measured", () => {
    const r = checkBudget(baseline, { "/": { rawBytes: 1 } }, 0.05);
    assert.equal(r.ok, false);
    assert.deepEqual(r.unmeasured, ["/"]);
  });

  it("lists removed routes without failing", () => {
    const r = checkBudget(baseline, { "/": { rawBytes: 1, gzipBytes: 100 * KB } }, 0.05);
    assert.equal(r.ok, true);
    assert.deepEqual(r.removed, ["/sign-in"]);
  });
});

describe("baseline file", () => {
  it("round-trips sorted gzip sizes", () => {
    const b = toBaseline({
      "/z": { rawBytes: 2, gzipBytes: 20 },
      "/a": { rawBytes: 1, gzipBytes: 10 },
    });
    assert.deepEqual(Object.keys(b.gzipBytes), ["/a", "/z"]);
    assert.deepEqual(parseBaseline(JSON.parse(JSON.stringify(b))), { "/a": 10, "/z": 20 });
  });

  it("refuses a baseline that is not the recorded shape", () => {
    assert.throws(() => parseBaseline({ gzipBytes: { "/": "big" } }), /bundle baseline/);
    assert.throws(() => parseBaseline([]), /bundle baseline/);
  });
});
