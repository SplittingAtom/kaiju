import { randomUUID } from "node:crypto";
import {
  appToolGrants,
  connectorGrants,
  connectorTasks,
  connectorUiResources,
  connectors,
  teamConnectors,
  threadConnectorsOff,
  threads,
  users,
  mcpElicitations,
  runs,
} from "../../schema/index.js";
import type { connectors as connectorsDomain } from "../../tenancy/connectors.js";
import type { ProbeFixture } from "./types.js";

export const connectorsFixtures: Record<(typeof connectorsDomain.team)[number], ProbeFixture> = {
  team_connectors: async (tx, teamId) => {
    const userId = randomUUID();
    await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
    const [connector] = await tx
      .insert(connectors)
      .values({ name: `probe-${randomUUID().slice(0, 8)}`, url: "https://mcp.probe.test/mcp" })
      .returning({ id: connectors.id });
    if (!connector) throw new Error("probe: connector insert returned nothing");
    await tx
      .insert(teamConnectors)
      .values({ teamId, connectorId: connector.id, exposure: "all", enabledBy: userId });
  },
  connector_grants: async (tx, teamId) => {
    const userId = randomUUID();
    await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
    const [connector] = await tx
      .insert(connectors)
      .values({
        name: `probe-${randomUUID().slice(0, 8)}`,
        url: "https://mcp.probe.test/mcp",
        authKind: "api_key",
      })
      .returning({ id: connectors.id });
    if (!connector) throw new Error("probe: connector insert returned nothing");
    // Opaque envelope-shaped text: the probe never decrypts it.
    await tx.insert(connectorGrants).values({
      teamId,
      userId,
      connectorId: connector.id,
      sealed: "e1.probe.not-a-real-envelope",
      keyId: "probe",
      hint: "••••test",
    });
  },
  thread_connectors_off: async (tx, teamId) => {
    const userId = randomUUID();
    await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
    const [thread] = await tx
      .insert(threads)
      .values({ teamId, ownerUserId: userId, title: "Probe" })
      .returning({ id: threads.id });
    const [connector] = await tx
      .insert(connectors)
      .values({ name: `probe-${randomUUID().slice(0, 8)}`, url: "https://mcp.probe.test/mcp" })
      .returning({ id: connectors.id });
    if (!thread || !connector) throw new Error("probe: insert returned nothing");
    await tx
      .insert(threadConnectorsOff)
      .values({ teamId, threadId: thread.id, connectorId: connector.id, turnedOffBy: userId });
  },
  app_tool_grants: async (tx, teamId) => {
    const userId = randomUUID();
    await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
    const [connector] = await tx
      .insert(connectors)
      .values({ name: `probe-${randomUUID().slice(0, 8)}`, url: "https://mcp.probe.test/mcp" })
      .returning({ id: connectors.id });
    if (!connector) throw new Error("probe: connector insert returned nothing");
    await tx
      .insert(teamConnectors)
      .values({ teamId, connectorId: connector.id, exposure: "all", enabledBy: userId });
    const hash = "0".repeat(64);
    await tx.insert(connectorUiResources).values({
      connectorId: connector.id,
      uri: "ui://probe/app",
      mimeType: "text/html;profile=mcp-app",
      html: "<!doctype html>",
      sha256: hash,
      pinnedHash: hash,
      approved: true,
    });
    await tx.insert(appToolGrants).values({
      teamId,
      connectorId: connector.id,
      templateUri: "ui://probe/app",
      toolName: "probe_write",
      inputSchemaSha256: hash,
      annotations: { destructiveHint: true },
      templatePinnedHash: hash,
      grantedBy: userId,
    });
  },
  connector_tasks: async (tx, teamId) => {
    // A task a connector started for a conversation's tool call (KOBE-987), still being polled.
    const userId = randomUUID();
    await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
    const [thread] = await tx
      .insert(threads)
      .values({ teamId, ownerUserId: userId, title: "Probe" })
      .returning({ id: threads.id });
    const [connector] = await tx
      .insert(connectors)
      .values({ name: `probe-${randomUUID().slice(0, 8)}`, url: "https://mcp.probe.test/mcp" })
      .returning({ id: connectors.id });
    if (!thread || !connector) throw new Error("probe: insert returned nothing");
    const now = new Date();
    await tx.insert(connectorTasks).values({
      teamId,
      threadId: thread.id,
      runId: randomUUID(),
      toolCallId: "tc_probe",
      userId,
      connectorId: connector.id,
      tool: "build",
      piName: "mcp__probe__build",
      taskId: `task-${randomUUID()}`,
      state: "working",
      pollIntervalMs: 5_000,
      expiresAt: new Date(now.getTime() + 3_600_000),
      nextPollAt: now,
    });
  },
  mcp_elicitations: async (tx, teamId) => {
    const userId = randomUUID();
    await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
    const [thread] = await tx
      .insert(threads)
      .values({ teamId, ownerUserId: userId, title: "Probe" })
      .returning({ id: threads.id });
    if (!thread) throw new Error("probe: thread insert returned nothing");
    const [run] = await tx
      .insert(runs)
      .values({
        teamId,
        threadId: thread.id,
        trigger: "user",
        status: "waiting_approval",
        startedAt: new Date(),
      })
      .returning({ id: runs.id });
    if (!run) throw new Error("probe: run insert returned nothing");
    const [connector] = await tx
      .insert(connectors)
      .values({ name: `probe-${randomUUID().slice(0, 8)}`, url: "https://mcp.probe.test/mcp" })
      .returning({ id: connectors.id });
    if (!connector) throw new Error("probe: connector insert returned nothing");
    await tx.insert(mcpElicitations).values({
      teamId,
      runId: run.id,
      threadId: thread.id,
      userId,
      sandboxId: "probe-sandbox",
      connectorId: connector.id,
      toolCallId: "probe-call",
      tool: "mcp__probe__ask",
      mode: "form",
      request: { message: "Probe?" },
      expiresAt: new Date(Date.now() + 600_000),
    });
  },
};
