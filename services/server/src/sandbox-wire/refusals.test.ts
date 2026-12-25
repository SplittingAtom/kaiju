import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { metrics } from "@kaiju/telemetry";
import { describe, expect, it } from "vitest";
import {
  countCloseRefusal,
  countFrameRefusal,
  countUpgradeRefusal,
  SANDBOX_WIRE_REFUSAL_REASONS,
} from "./refusals.js";

const refusals = (reason: string) => metrics.value("kaiju_sandbox_wire_refusals_total", { reason });

/** How much each reason moved while `act` ran. */
async function moved(reasons: readonly string[], act: () => void): Promise<number[]> {
  const before = await Promise.all(reasons.map(refusals));
  act();
  const after = await Promise.all(reasons.map(refusals));
  return after.map((n, i) => n - (before[i] ?? 0));
}

describe("kaiju_sandbox_wire_refusals_total (KOBE-1107)", () => {
  it("counts an upgrade refusal under its fixed label, anything unknown as other", async () => {
    const d = await moved(["invalid_token", "rate_limited", "other"], () => {
      countUpgradeRefusal("token");
      countUpgradeRefusal("rate");
      countUpgradeRefusal("some new reason with spaces");
    });
    expect(d).toEqual([1, 1, 1]);
  });

  it("counts frames refused (run_not_active, malformed_frame), not errors of the server's own", async () => {
    const d = await moved(
      ["run_not_active", "malformed_frame", "pi_unavailable", "internal"],
      () => {
        countFrameRefusal("run_not_active");
        countFrameRefusal("malformed_frame");
        countFrameRefusal("pi_unavailable");
        countFrameRefusal("internal");
      },
    );
    expect(d).toEqual([1, 1, 0, 0]);
  });

  it("counts refusing closes (lease_violation, unsupported_version, unauthorized), not routine ones", async () => {
    const reasons = ["lease_violation", "unsupported_version", "unauthorized", "replaced"];
    const d = await moved(reasons, () => {
      for (const r of [
        "lease_violation",
        "unsupported_version",
        "unauthorized",
        "replaced",
        "hibernating",
        "heartbeat_timeout",
        "internal",
      ] as const) {
        countCloseRefusal(r);
      }
    });
    expect(d).toEqual([1, 1, 1, 0]);
  });

  it("every label value is lower snake case and listed in docs/metrics.md", () => {
    const doc = readFileSync(
      fileURLToPath(new URL("../../../../docs/metrics.md", import.meta.url)),
      "utf8",
    );
    for (const reason of SANDBOX_WIRE_REFUSAL_REASONS) {
      expect(reason).toMatch(/^[a-z][a-z_]*$/);
      expect(doc).toContain(`\`${reason}\``);
    }
  });
});
