import { metrics } from "@kaiju/telemetry";
import { describe, expect, it } from "vitest";
import { NO_SEND_STEPS, SEND_STEPS, sendSteps } from "./send-steps.js";

const count = (step: string) => metrics.value("kaiju_send_step_duration_seconds", { step });
const sum = async (step: string) => {
  const text = await metrics.text();
  const m = new RegExp(
    `kaiju_send_step_duration_seconds_sum\\{step="${step}"\\} ([0-9.e+-]+)`,
  ).exec(text);
  return Number(m?.[1] ?? 0);
};

describe("send steps (KOBE-1085)", () => {
  it("records the time since the previous mark under each step", async () => {
    let t = 1_000_000n;
    const steps = sendSteps(0n, () => t);
    const before = { auth: await count("auth"), gate: await count("gate") };
    const authSum = await sum("auth");
    const gateSum = await sum("gate");
    steps.mark("auth"); // 1 ms after the start
    t = 26_000_000n;
    steps.mark("gate"); // 25 ms later
    expect(await count("auth")).toBe(before.auth + 1);
    expect(await count("gate")).toBe(before.gate + 1);
    expect((await sum("auth")) - authSum).toBeCloseTo(0.001, 6);
    expect((await sum("gate")) - gateSum).toBeCloseTo(0.025, 6);
  });

  it("never records a negative time, and the no-op timer records nothing", async () => {
    const steps = sendSteps(10n, () => 5n);
    const reply = await sum("reply");
    steps.mark("reply");
    expect(await sum("reply")).toBe(reply);
    const before = await count("wake");
    NO_SEND_STEPS.mark("wake");
    expect(await count("wake")).toBe(before);
  });

  it("is a closed set of step names", () => {
    expect(SEND_STEPS).toEqual([
      "auth",
      "gate",
      "prepare",
      "lock",
      "policy",
      "insert",
      "wake",
      "commit",
      "dispatch",
      "reply",
    ]);
  });
});
