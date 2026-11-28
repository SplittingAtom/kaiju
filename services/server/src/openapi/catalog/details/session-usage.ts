import { untyped } from "../build.js";
import { arr, dateTime, int, nullable, num, obj, oneOfStrings, str, uuid } from "../json.js";

/**
 * Active sessions on the console homes (KOBE-851): `GET /v1/team/sessions` and
 * `GET /v1/site/sessions`. Built by `session-usage/report.ts` without a schema. CPU in cores,
 * memory in bytes; usage is null when the metrics API is not available (`metrics.reason`).
 */

const usage = obj({ cpuCores: num, memoryBytes: int });

const metrics = obj({
  available: { type: "boolean" },
  "reason?": oneOfStrings("not_configured", "disabled", "no_metrics_api", "forbidden", "error"),
});

export const TeamSessions = untyped(
  "TeamSessions",
  obj({
    metrics,
    sessions: arr(
      obj({
        member: obj({ id: uuid, name: str }),
        agents: arr(str),
        state: oneOfStrings("waiting_approval", "running", "queued", "idle"),
        sandbox: oneOfStrings("awake", "asleep"),
        startedAt: dateTime,
        hibernatesAt: nullable(dateTime),
        usage: nullable(usage),
      }),
    ),
    sandboxLimit: nullable(usage),
    totals: obj({
      sessions: int,
      awakeSandboxes: int,
      activeRuns: int,
      usage: nullable(usage),
      quota: nullable(usage),
    }),
    refreshedAt: dateTime,
  }),
);

export const SiteSessions = untyped(
  "SiteSessions",
  obj({
    metrics,
    workspaces: arr(
      obj({
        id: uuid,
        slug: str,
        name: str,
        awakeSandboxes: int,
        activeRuns: int,
        usage: nullable(usage),
        quota: nullable(usage),
      }),
    ),
    nodes: obj({
      metrics,
      items: arr(
        obj({
          name: str,
          cpuCores: num,
          memoryBytes: int,
          "cpuAllocatableCores?": num,
          "memoryAllocatableBytes?": int,
        }),
      ),
    }),
    refreshedAt: dateTime,
  }),
);
