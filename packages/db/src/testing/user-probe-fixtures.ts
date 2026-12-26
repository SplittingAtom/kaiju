import { randomUUID } from "node:crypto";
import type { KaijuTx } from "../client.js";
import { agentSuggestionState, connectors, memberConnectorCredentials } from "../schema/index.js";
import type { UserTable } from "../tenancy.js";

/** Inserts one row into a user table for `userId` (inside a withUser transaction; KOBE-934). */
export type UserProbeFixture = (tx: KaijuTx, userId: string) => Promise<void>;

/**
 * One row-inserting fixture per user table, used by the cross-user probe suite
 * (`user-probe.db.test.ts`). A Record over UserTable, so a user table without a fixture fails to
 * compile.
 */
export const USER_PROBE_FIXTURES: Readonly<Record<UserTable, UserProbeFixture>> = {
  member_connector_credentials: async (tx, userId) => {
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
    await tx.insert(memberConnectorCredentials).values({
      userId,
      connectorId: connector.id,
      sealed: "e1.probe.not-a-real-envelope",
      keyId: "probe",
      hint: "••••test",
      urlSha256: "0".repeat(64),
    });
  },
  // KOBE-1097: the member's own offer throttle and opt-out (one row per member).
  agent_suggestion_state: async (tx, userId) => {
    await tx.insert(agentSuggestionState).values({ userId, lastOfferedAt: new Date() });
  },
};
