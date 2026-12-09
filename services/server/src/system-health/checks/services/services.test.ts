import { describe, expect, it } from "vitest";
import { DEFAULT_THRESHOLDS as T } from "../../thresholds.js";
import { rateEmbeddings, rateScheduler, rateWorkspaceSync } from "./activity.js";
import { rateForwarding } from "./audit-forwarding.js";
import { rateMail } from "./mail.js";
import { rateProxy } from "./proxies.js";
import { rateConnectors, rateSiteBudget } from "./site.js";

// KOBE-930 (SH-3 ac-2): the Services card's ratings from their facts.
const NOW = new Date("2026-12-08T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const MIN = 60_000;

describe("site_budget", () => {
  it("is yellow past the warning and red past 100 %", () => {
    expect(rateSiteBudget(null)).toEqual({ status: "green", label: "Within the Site budget" });
    expect(rateSiteBudget(80)).toMatchObject({ status: "yellow", value: "80 %" });
    expect(rateSiteBudget(100)).toMatchObject({ status: "red", label: "Site budget used up" });
  });
});

describe("connectors", () => {
  it("is yellow while any fails, red once that lasted the threshold", () => {
    expect(rateConnectors({ total: 0, failing: 0, previous: null }, NOW, T).status).toBe("green");
    expect(rateConnectors({ total: 3, failing: 0, previous: null }, NOW, T)).toEqual({
      status: "green",
      label: "All 3 connectors passing their check",
    });
    expect(rateConnectors({ total: 3, failing: 1, previous: null }, NOW, T)).toEqual({
      status: "yellow",
      label: "1 of 3 connectors failing their check",
      value: "1 of 3",
    });
    const yellowSince = (ms: number) => ({ status: "yellow" as const, since: ago(ms) });
    expect(
      rateConnectors({ total: 3, failing: 1, previous: yellowSince(30 * MIN) }, NOW, T).status,
    ).toBe("yellow");
    expect(
      rateConnectors({ total: 3, failing: 1, previous: yellowSince(61 * MIN) }, NOW, T),
    ).toMatchObject({
      status: "red",
      label: "1 of 3 connectors failing their check for over 60 min",
    });
    // Stays red while failing; green again once none fail.
    const red = { status: "red" as const, since: ago(MIN) };
    expect(rateConnectors({ total: 3, failing: 2, previous: red }, NOW, T).status).toBe("red");
    expect(rateConnectors({ total: 3, failing: 0, previous: red }, NOW, T).status).toBe("green");
    // A previous green (just turned) starts the clock at zero.
    const green = { status: "green" as const, since: ago(10 * 60 * MIN) };
    expect(rateConnectors({ total: 3, failing: 1, previous: green }, NOW, T).status).toBe("yellow");
  });
});

describe("egress_proxy / mcp_proxy", () => {
  it("is red when /healthz does not answer, unknown without a probe", async () => {
    expect(await rateProxy(undefined)).toEqual({
      status: "unknown",
      label: "Not visible to Kaiju",
    });
    expect((await rateProxy(async () => true)).status).toBe("green");
    expect((await rateProxy(async () => false)).status).toBe("red");
    expect((await rateProxy(() => Promise.reject(new Error("ECONNREFUSED 10.0.0.1")))).status).toBe(
      "red",
    );
  });
});

describe("embeddings", () => {
  it("rates the last hour's embedding calls when a model is set", () => {
    expect(rateEmbeddings({ configured: false }, T)).toEqual({
      status: "not_configured",
      label: "No embedding model set",
    });
    expect(rateEmbeddings({ configured: true, calls: 0, failed: 0 }, T).status).toBe("green");
    expect(rateEmbeddings({ configured: true, calls: 40, failed: 0 }, T).status).toBe("green");
    expect(rateEmbeddings({ configured: true, calls: 40, failed: 2 }, T)).toEqual({
      status: "yellow",
      label: "2 of 40 embedding calls failed in the last hour",
      value: "2 of 40",
    });
  });
});

describe("mail", () => {
  it("is unknown without SMTP, yellow on a failure in the hour, red when the last 5 failed", () => {
    expect(rateMail(null, T)).toEqual({
      status: "not_configured",
      label: "No mail server configured",
    });
    expect(rateMail({ failedLastHour: 0, recent: [] }, T).label).toBe("No emails sent recently");
    expect(rateMail({ failedLastHour: 0, recent: [false, false] }, T)).toEqual({
      status: "green",
      label: "Sending",
    });
    expect(rateMail({ failedLastHour: 1, recent: [true, false] }, T).status).toBe("yellow");
    expect(rateMail({ failedLastHour: 5, recent: [true, true, true, true, true] }, T)).toEqual({
      status: "red",
      label: "The last 5 emails failed to send",
    });
    expect(rateMail({ failedLastHour: 0, recent: [true, true, true, true] }, T).status).toBe(
      "green",
    );
  });
});

describe("audit_forwarding", () => {
  const d = (over: Record<string, unknown>) =>
    ({
      destination: "syslog",
      status: "ok",
      behind: 0,
      lastSuccessAt: ago(MIN).toISOString(),
      ...over,
    }) as never;
  it("rates lag and failing exports per destination", () => {
    expect(rateForwarding(null, NOW, T).status).toBe("unknown");
    expect(rateForwarding([], NOW, T)).toEqual({
      status: "not_configured",
      label: "No forwarding destination set",
    });
    expect(rateForwarding([d({})], NOW, T)).toEqual({ status: "green", label: "Up to date" });
    expect(rateForwarding([d({ behind: 3 })], NOW, T).status).toBe("green");
    expect(
      rateForwarding([d({ behind: 3, lastSuccessAt: ago(20 * MIN).toISOString() })], NOW, T),
    ).toEqual({ status: "yellow", label: "Syslog: 3 events waiting, last delivery 20 min ago" });
    expect(
      rateForwarding([d({ behind: 3, lastSuccessAt: ago(3 * 60 * MIN).toISOString() })], NOW, T)
        .status,
    ).toBe("red");
    expect(rateForwarding([d({ behind: 3, status: "retrying" })], NOW, T).status).toBe("yellow");
    expect(
      rateForwarding([d({}), d({ destination: "otlp", status: "failing", behind: 9 })], NOW, T),
    ).toEqual({ status: "red", label: "OTLP: exports failing" });
    expect(rateForwarding([d({ status: "pending", behind: null })], NOW, T).status).toBe("yellow");
  });
});

describe("scheduler and workspace_sync", () => {
  it("rate the oldest waiting item", () => {
    expect(rateScheduler(null, NOW, T)).toEqual({ status: "green", label: "No schedules due" });
    expect(rateScheduler(ago(MIN), NOW, T).status).toBe("green");
    expect(rateScheduler(ago(6 * MIN), NOW, T)).toEqual({
      status: "yellow",
      label: "Oldest due schedule waiting 6 min",
      value: "6 min",
    });
    expect(rateScheduler(ago(31 * MIN), NOW, T).status).toBe("red");
    expect(rateWorkspaceSync(null, NOW, T).status).toBe("green");
    expect(rateWorkspaceSync(ago(16 * MIN), NOW, T).status).toBe("yellow");
    expect(rateWorkspaceSync(ago(121 * MIN), NOW, T).status).toBe("red");
  });
});
