import pg from "pg";
import { waitFor } from "@kaiju/protocol/testing";

/**
 * KOBE-1104: waits until `count` models listeners (application_name kaiju-gateway-listen) in this
 * database have run their LISTEN, so a test can rely on hints. Connects as `url`'s role, which
 * must be the listeners' own (other roles' query text is hidden in pg_stat_activity).
 */
export async function waitForModelsListeners(url: string, count: number): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await waitFor(
      async () => {
        const { rows } = await client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE application_name = 'kaiju-gateway-listen' AND datname = current_database()
              AND query LIKE 'LISTEN %'`,
        );
        return (rows[0]?.n ?? 0) >= count;
      },
      { timeout: 10_000, description: `${count} models listener(s) subscribed` },
    );
  } finally {
    await client.end();
  }
}
