import { Hono } from "hono";
import { z } from "zod";
import {
  decideStreamOpen,
  epilogueOpen,
  resolveResumeCursor,
  type KaijuEvent,
} from "@kaiju/protocol";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import { teamRoleAllows } from "../authz/permissions.js";
import type { ServerDeps } from "../deps.js";
import { createRunEventStream, type StreamSource } from "../event-stream/stream.js";
import { withTeam } from "@kaiju/db";
import { viewerProjectIds } from "../threads/references.js";
import { canWatchThread } from "../event-stream/visibility.js";
import {
  committedEntries,
  loadAdminResultGate,
  redactEvent,
  scriptsAfterStore,
  type AdminResultGate,
} from "../threads/admin-redaction.js";
import { SSE_HEADERS, nodeResponseDestroyer } from "../http/sse.js";

const uuid = z.uuid();

/**
 * Kaiju Event Stream (spec §6.1 `GET /v1/runs/{id}/events`, §6.2, D16). Scoped to the active team
 * (D9); a run is visible to whoever may read its thread. Unknown runs, other teams' runs and
 * teammates' private runs all answer the same 404, so the endpoint is no existence oracle.
 */
export function runEventsRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  app.use(requireTeam(deps));

  app.get("/:runId/events", requireTeamPermission("team.chat"), async (c) => {
    // Read per request, so routes that never stream don't touch the event-stream dependencies.
    const { hub, reader, timings } = deps.eventStream;
    const notFound = () => c.json({ code: "not_found", message: "Run not found." }, 404);
    const runId = c.req.param("runId").toLowerCase();
    if (!uuid.safeParse(runId).success) return notFound();
    const cursor = resolveResumeCursor({
      startingAfter: c.req.query("starting_after"),
      lastEventId: c.req.header("last-event-id"),
    });
    if (!cursor.ok) {
      return c.json(
        { code: "invalid_cursor", message: "starting_after and Last-Event-ID must be a seq." },
        400,
      );
    }

    const team = c.get("team");
    const user = c.get("user");
    const sessionId = c.get("sessionId");
    const memberOf = () =>
      withTeam(deps.database.db, team.id, (tx) => viewerProjectIds(tx, team.id, user.id));
    const run = await reader.loadRun(team.id, runId);
    if (
      !run ||
      !canWatchThread(run, user.id, run.ownerUserId === user.id ? [] : await memberOf())
    ) {
      return notFound();
    }
    // No honest client holds a seq the run hasn't issued (seq is assigned on commit). Refuse it
    // instead of waiting for it, which also ends EventSource's reconnect loop (non-200 stops it).
    // Ended runs answer 204 below, per the contract.
    if (!run.ended && !run.compacted && cursor.after > run.lastSeq) {
      return c.json(
        { code: "invalid_cursor", message: "The cursor is beyond this run's last event." },
        400,
      );
    }

    // A reconnect after `run.completed` while its epilogue is open (KOBE-234) streams again.
    const record = run.ended && !run.compacted ? await reader.epilogue(team.id, runId) : null;
    const pastTerminal = record !== null && cursor.after >= record.terminalSeq;
    const epilogue = pastTerminal
      ? {
          purposes: record.purposes,
          written: record.written,
          completedAtMs: record.completedAtMs,
        }
      : undefined;
    const decision = decideStreamOpen({
      ended: run.ended,
      events_compacted: run.compacted,
      last_seq: run.lastSeq,
      cursor: cursor.after,
      epilogue_open:
        epilogue !== undefined &&
        epilogueOpen({
          epilogue: epilogue.purposes,
          written: epilogue.written,
          completedAtMs: epilogue.completedAtMs,
          nowMs: Date.now(),
        }),
    });
    if (decision.kind === "gone") {
      return c.json(
        {
          error: {
            code: "events_compacted",
            message: "This run's events were folded into the thread; load the thread instead.",
          },
        },
        410,
      );
    }
    if (decision.kind === "no_content") return c.body(null, 204);

    const release = hub.acquireSlot(user.id);
    if (!release) {
      return c.json(
        { code: "too_many_streams", message: "Too many open streams. Close a tab and retry." },
        429,
      );
    }

    // KOBE-623 (KA6): a reader of a shared thread gets no Kaiju admin output they lack the
    // permission for (read at open and again at every revalidation, so a role change applies).
    const loadGate = () =>
      run.ownerUserId === user.id
        ? Promise.resolve(undefined)
        : withTeam(deps.database.db, team.id, (tx) =>
            loadAdminResultGate(tx, { teamId: team.id, userId: user.id }, run.ownerUserId),
          );
    let gate = await loadGate();
    /** A page as this reader may see it; its entries were stored with its events (one commit). */
    const redacted = async (events: readonly KaijuEvent[], current: AdminResultGate) => {
      const entries = committedEntries(events);
      const afterStore =
        entries.length === 0
          ? new Set<string>()
          : await withTeam(deps.database.db, team.id, (tx) =>
              scriptsAfterStore(tx, team.id, run.threadId, entries),
            );
      return events.map((e) => redactEvent(e, current, afterStore));
    };
    const source: StreamSource = {
      read: async (after) => {
        const page = await reader.readPage(team.id, runId, after);
        return gate === undefined ? page : { ...page, events: await redacted(page.events, gate) };
      },
      async revalidate() {
        const access = await reader.access({ teamId: team.id, runId, userId: user.id, sessionId });
        gate = await loadGate();
        return (
          access.sessionLive &&
          teamRoleAllows(access.role, "team.chat") &&
          access.ownerUserId !== null &&
          canWatchThread(
            {
              ownerUserId: access.ownerUserId,
              projectId: access.projectId,
              sharedToProject: access.sharedToProject,
              sharedToTeam: access.sharedToTeam,
            },
            user.id,
            access.ownerUserId === user.id ? [] : await memberOf(),
          )
        );
      },
    };
    const body = createRunEventStream({
      runId,
      cursor: cursor.after,
      source,
      hub,
      timings,
      onEnd: release,
      abortConnection: nodeResponseDestroyer(c.env),
      ...(epilogue ? { epilogue } : {}),
    });
    return new Response(body, { status: 200, headers: SSE_HEADERS });
  });

  return app;
}
