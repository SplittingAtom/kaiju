// Chat load test (KOBE-966), client side. Runs inside a Kaiju server pod (`node --input-type=module
// -` with this file on stdin, see e2e/load-chat.sh), so it has the site's database URL and talks
// to the server through its Service: requests spread over the server replicas like real members'
// do. Each member sends its own X-Forwarded-For address (TEST-NET-2), so per-address sign-in
// limits apply per member as behind the ingress.
//
// The config is the last argument, base64 JSON (it passes ssh and kubectl unchanged). `mode`:
//   fixtures  members and two Workspaces through the API (site invitations are issued with the
//             server's own function instead of a mail round trip), the stub model as their default
//   stub      the stub model as a Site provider and catalog entry (admin API, as the Owner)
//   load      N members x M sessions of streamed chat turns for `durationS`, while a sampler reads
//             pg_stat_activity and pg_stat_database every second; prints percentiles and peaks
//   cleanup   deactivates the load members, removes the stub alias and provider, and asks for the
//             load Workspaces' deletion (a second Site admin approves it in the console)
// The members' password comes in the config (e2e/load-chat.sh keeps it out of the repository and
// never prints it); nothing here prints it either.
// Every mode prints `key=value` lines (and one `result=<json>` for load) for e2e/load-chat.sh.

const config = JSON.parse(Buffer.from(process.argv.at(-1) ?? "", "base64").toString("utf8"));
const BASE = config.base;
const ORIGIN = new URL(process.env.KAIJU_PUBLIC_URL).origin;
const PASSWORD = config.password;
if (
  ["fixtures", "load"].includes(config.mode) &&
  !(typeof PASSWORD === "string" && PASSWORD.length >= 16)
) {
  throw new Error("config.password (at least 16 characters) is required");
}
/** The stub's canned answer (fake-llm.ts `openaiLongAnswer`): proof the stub, not a real model, answered. */
const STUB_TEXT = /\d+\. fake line \d+ of \d+, streamed slowly\./;
const out = (key, value) => console.log(`${key}=${value}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TERMINAL = new Set(["run.completed", "run.failed", "run.interrupted", "run.budget_stopped"]);

function client(ip) {
  const jar = new Map();
  const headers = (team, extra) => ({
    origin: ORIGIN,
    "content-type": "application/json",
    "x-forwarded-for": ip,
    ...(team ? { "x-kaiju-team": team } : {}),
    cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
    ...extra,
  });
  const keep = (res) => {
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const at = pair.indexOf("=");
      jar.set(pair.slice(0, at), pair.slice(at + 1));
    }
  };
  const self = {
    team: undefined,
    async call(method, path, body) {
      const res = await fetch(BASE + path, {
        method,
        headers: headers(self.team),
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      keep(res);
      const text = await res.text();
      let json = {};
      try {
        json = JSON.parse(text);
      } catch {
        // not JSON
      }
      return { status: res.status, json, text };
    },
    stream(runId, signal) {
      return fetch(`${BASE}/v1/runs/${runId}/events`, {
        headers: headers(self.team, { accept: "text/event-stream" }),
        signal,
      });
    },
    async signIn(email, password = PASSWORD) {
      // Sign-in is rate limited per address (3 per 10 s): wait out a 429.
      for (let i = 0; ; i += 1) {
        const res = await self.call("POST", "/api/auth/sign-in/email", { email, password });
        if (res.status !== 429 || i >= 3) return res;
        await sleep(11_000);
      }
    },
    async useTeam(teamId) {
      self.team = teamId;
      return (await self.call("PUT", "/v1/me/teams/active", { teamId })).status;
    },
  };
  return self;
}

/** Reads an SSE response; calls onEvent({seq, type, data}) per event; true from it stops. */
async function readEvents(res, onEvent) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let at;
    while ((at = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, at);
      buffer = buffer.slice(at + 2);
      const fields = {};
      for (const line of block.split("\n")) {
        const colon = line.indexOf(":");
        if (colon <= 0) continue;
        fields[line.slice(0, colon)] = line.slice(colon + 1).replace(/^ /, "");
      }
      if (fields.id === undefined || fields.event === undefined) continue;
      const data = JSON.parse(fields.data ?? "null");
      if (onEvent({ seq: Number(fields.id), type: fields.event, data }) === true) return;
    }
  }
}

async function ownerClient() {
  const owner = client("198.51.100.250");
  const signedIn = await owner.signIn(config.owner.email, config.owner.password);
  if (signedIn.status !== 200) throw new Error(`owner sign-in: ${signedIn.status}`);
  return { owner, ownerId: signedIn.json.user.id };
}

// --- stub model -----------------------------------------------------------------------------

/**
 * The stub as a keyless OpenAI-compatible Site provider and a catalog alias (idempotent). Prints
 * `stub_provider=ok` / `stub_alias=ok` only when what is there (new or already present) points at
 * the stub: a provider or alias of that name aimed anywhere else (a paid model) is refused.
 */
async function stub() {
  const { owner } = await ownerClient();
  const provider = await owner.call("POST", "/v1/site/models/providers", {
    kind: "openai_compatible",
    id: config.providerId,
    name: "Load test stub",
    base_url: config.stubUrl,
    allow_private_network: true,
  });
  out("provider", provider.status);
  const catalog = await owner.call("POST", "/v1/site/models/catalog", {
    alias: config.modelAlias,
    provider_id: config.providerId,
    model: "stub",
  });
  out("catalog", catalog.status);
  const models = await owner.call("GET", "/v1/site/models");
  const p = (models.json.providers ?? []).find((x) => x.id === config.providerId);
  const a = (models.json.catalog ?? []).find((x) => x.alias === config.modelAlias);
  const stubBase = (u) => (u ?? "").replace(/\/+$/, "") === config.stubUrl.replace(/\/+$/, "");
  out(
    "stub_provider",
    p && p.kind === "openai_compatible" && stubBase(p.base_url) && !p.key_set ? "ok" : "wrong",
  );
  out(
    "stub_alias",
    a && a.provider_id === config.providerId && a.model === "stub" ? "ok" : "wrong",
  );
}

/** Owner-side undo: members deactivated, stub alias and provider removed, Workspace deletion asked. */
async function cleanup() {
  const { owner } = await ownerClient();
  const emails = new Set(config.users.map((u) => u.email));
  const users = (await owner.call("GET", "/v1/site/users")).json.users ?? [];
  let deactivated = 0;
  for (const u of users.filter((x) => emails.has(x.email) && x.deactivatedAt === null)) {
    const res = await owner.call("POST", `/v1/site/users/${u.id}/deactivate`, {});
    if (res.status === 200) deactivated += 1;
    else out(`deactivate_failed_${u.email.split("@")[0]}`, res.status);
  }
  out("deactivated", deactivated);
  out(
    "alias_deleted",
    (await owner.call("DELETE", `/v1/site/models/catalog/${config.modelAlias}`)).status,
  );
  out(
    "provider_deleted",
    (await owner.call("DELETE", `/v1/site/models/providers/${config.providerId}`)).status,
  );
  const teams = (await owner.call("GET", "/v1/site/teams")).json.teams ?? [];
  for (const team of config.teams) {
    const t = teams.find((x) => x.slug === team.slug);
    if (!t) {
      out(`deletion_${team.key}`, "absent");
      continue;
    }
    const asked = await owner.call("POST", `/v1/site/teams/${t.id}/deletion`, {
      slug: team.slug,
      reason: "KOBE-966 load test fixtures",
    });
    out(`deletion_${team.key}`, asked.status);
  }
}

// --- fixtures -------------------------------------------------------------------------------

async function ensureUser(owner, ownerId, user, database) {
  const c = client(user.ip);
  if ((await c.signIn(user.email)).status === 200) return c;
  // Deactivated by an earlier cleanup: reactivate and sign in again.
  const listed = (await owner.call("GET", "/v1/site/users")).json.users ?? [];
  const known = listed.find((u) => u.email === user.email);
  if (known?.deactivatedAt) {
    await owner.call("POST", `/v1/site/users/${known.id}/reactivate`, {});
    if ((await c.signIn(user.email)).status === 200) return c;
  }
  const { issueInvite } = await import("/app/dist/invitations/site-invites.js");
  const { runWithAuditContext } = await import("/app/dist/audit/context.js");
  // Audited as the Owner, like POST /v1/site/invites (which mails the token instead).
  const invite = await runWithAuditContext(
    { actor: { kind: "user", id: ownerId }, ip: null, userAgent: "kaiju-load" },
    () => issueInvite(database.db, { email: user.email, invitedBy: ownerId }),
  );
  if (invite === "user_exists") {
    throw new Error(`${user.email} exists but cannot sign in (password differs from this run's)`);
  }
  const accepted = await c.call("POST", "/api/auth/invitation/accept", {
    token: invite.token,
    name: user.name,
    password: PASSWORD,
  });
  if (accepted.status !== 200) throw new Error(`accept ${user.email}: ${accepted.status}`);
  return c;
}

async function fixtures() {
  const { owner, ownerId } = await ownerClient();
  const { createDb } = await import("/app/node_modules/@kaiju/db/dist/index.js");
  const database = createDb(process.env.KAIJU_DATABASE_URL, { max: 2 });
  const clients = new Map();
  const ids = new Map();
  try {
    for (const user of config.users) {
      const c = await ensureUser(owner, ownerId, user, database);
      const me = await c.call("GET", "/v1/me");
      clients.set(user.key, c);
      ids.set(user.key, me.json.id ?? me.json.user?.id);
    }
  } finally {
    await database.close();
  }
  const listed = await owner.call("GET", "/v1/site/teams");
  const teamIds = {};
  for (const team of config.teams) {
    const members = config.users.filter((u) => u.team === team.key);
    let id = (listed.json.teams ?? []).find((t) => t.slug === team.slug)?.id;
    if (!id) {
      const made = await owner.call("POST", "/v1/site/teams", {
        slug: team.slug,
        name: team.name,
        adminUserId: ids.get(members[0].key),
      });
      if (made.status !== 201) throw new Error(`team ${team.slug}: ${made.text}`);
      id = made.json.team.id;
    }
    teamIds[team.key] = id;
    const admin = clients.get(members[0].key);
    await admin.useTeam(id);
    for (const member of members.slice(1)) {
      const mc = clients.get(member.key);
      if ((await mc.useTeam(id)) === 200) continue; // already a member
      const invited = await admin.call("POST", "/v1/team/invites", {
        email: member.email,
        role: "member",
      });
      if (invited.status !== 202) throw new Error(`invite ${member.email}: ${invited.text}`);
      const accepted = await mc.call("POST", `/v1/me/invites/${id}/accept`);
      if (accepted.status !== 200) throw new Error(`join ${member.email}: ${accepted.text}`);
    }
    const enabled = await admin.call("PUT", `/v1/team/models/${config.modelAlias}`, {
      enabled: true,
      is_default: true,
    });
    out(`models_${team.key}`, enabled.status);
  }
  for (const user of config.users) {
    out(`member_${user.key}`, await clients.get(user.key).useTeam(teamIds[user.team]));
  }
  console.log(`fixtures=${JSON.stringify({ teams: teamIds })}`);
}

// --- load -----------------------------------------------------------------------------------

/** Latencies by name, errors by kind, turn outcomes. */
function recorder() {
  const series = new Map();
  const errors = new Map();
  const terminals = new Map();
  return {
    time(name, ms) {
      if (!series.has(name)) series.set(name, []);
      series.get(name).push(ms);
    },
    error(kind, detail) {
      const e = errors.get(kind) ?? { count: 0, sample: detail };
      e.count += 1;
      errors.set(kind, e);
    },
    terminal(type) {
      terminals.set(type, (terminals.get(type) ?? 0) + 1);
    },
    summary() {
      const pct = (xs, p) => xs[Math.min(xs.length - 1, Math.ceil((p / 100) * xs.length) - 1)];
      const latency = {};
      for (const [name, xs] of series) {
        const s = [...xs].sort((a, b) => a - b);
        latency[name] = {
          n: s.length,
          p50: Math.round(pct(s, 50)),
          p95: Math.round(pct(s, 95)),
          p99: Math.round(pct(s, 99)),
          max: Math.round(s.at(-1)),
        };
      }
      return {
        latency,
        errors: Object.fromEntries(errors),
        terminals: Object.fromEntries(terminals),
      };
    },
  };
}

/** Times an API call; a non-2xx is an error of kind `<name> <status>`. */
async function timed(rec, name, fn) {
  const t0 = performance.now();
  const res = await fn();
  rec.time(name, performance.now() - t0);
  if (res.status < 200 || res.status > 299)
    rec.error(`${name} ${res.status}`, res.text?.slice(0, 200));
  return res;
}

/** One chat turn: send, follow the run's stream to its end; latencies to the recorder. */
async function turn(rec, c, threadId, prompt, measured) {
  const t0 = performance.now();
  const sent = await (measured
    ? timed(rec, "send_ms", () =>
        c.call("POST", `/v1/threads/${threadId}/messages`, { content: prompt }),
      )
    : c.call("POST", `/v1/threads/${threadId}/messages`, { content: prompt }));
  const runId = sent.json.run_id;
  if (!runId) return { ok: false, why: `send ${sent.status}` };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.turnTimeoutMs ?? 180_000);
  let first;
  let firstText;
  let terminal;
  let text = "";
  try {
    const res = await c.stream(runId, controller.signal);
    if (res.status !== 200) {
      if (measured) rec.error(`stream ${res.status}`, runId);
      return { ok: false, why: `stream ${res.status}` };
    }
    await readEvents(res, (e) => {
      first ??= performance.now();
      if (e.type === "text.delta") {
        firstText ??= performance.now();
        text += e.data?.payload?.delta ?? "";
      }
      if (TERMINAL.has(e.type)) {
        terminal = e;
        return true;
      }
      return false;
    });
    await res.body?.cancel().catch(() => {});
  } catch (err) {
    if (measured) rec.error(err?.name === "AbortError" ? "turn timeout" : "stream broken", runId);
    return { ok: false, why: String(err?.name ?? err) };
  } finally {
    clearTimeout(timer);
  }
  // Only the stub's canned text counts: any other answer may be a paid model, so the run stops.
  const stubbed = STUB_TEXT.test(text);
  if (terminal?.type === "run.completed" && !stubbed) notStub += 1;
  if (!measured) {
    const done = terminal?.type === "run.completed";
    return {
      ok: done && stubbed,
      why: done && !stubbed ? "not_the_stub" : (terminal?.type ?? "none"),
    };
  }
  const type = terminal?.type ?? "none";
  if (type === "run.completed" && !stubbed) rec.error("answer not from the stub model", runId);
  rec.terminal(type);
  if (type !== "run.completed") {
    rec.error(`terminal ${type} ${terminal?.data?.payload?.error?.code ?? ""}`.trim(), runId);
  }
  if (first !== undefined) rec.time("first_event_ms", first - t0);
  if (firstText !== undefined) rec.time("first_text_ms", firstText - t0);
  rec.time("turn_ms", performance.now() - t0);
  return { ok: type === "run.completed" };
}

/** Completed turns whose answer was not the stub's: any stops every session at once. */
let notStub = 0;

/** One session: its own thread, turns until the deadline, a thread read after each turn. */
async function session(rec, c, key, index, deadline) {
  const made = await timed(rec, "create_thread_ms", () =>
    c.call("POST", "/v1/threads", { title: `load ${key}-${index}` }),
  );
  const threadId = made.json.thread_id;
  if (!threadId) return 0;
  let turns = 0;
  while (performance.now() < deadline && notStub === 0) {
    const prompt = `load ${key}-${index} turn ${turns + 1}: kaiju-long-answer=${config.lines}`;
    await turn(rec, c, threadId, prompt, true);
    turns += 1;
    await timed(rec, "thread_read_ms", () => c.call("GET", `/v1/threads/${threadId}`));
    await sleep(config.thinkMs * (0.5 + Math.random()));
  }
  return turns;
}

/** The sidebar: each member lists their threads every few seconds while the sessions run. */
async function sidebar(rec, c, deadline) {
  while (performance.now() < deadline && notStub === 0) {
    await timed(rec, "list_threads_ms", () => c.call("GET", "/v1/threads?limit=50"));
    await sleep(5_000 * (0.5 + Math.random()));
  }
}

/** Database facts every second (app role): connections, lock waits, transactions. */
function sampler(database, sql) {
  const samples = [];
  let stop = false;
  const read = async () =>
    (
      await database.db.execute(sql`
        SELECT (SELECT json_object_agg(app, n) FROM (
                  SELECT coalesce(nullif(application_name, ''), '-') AS app, count(*) AS n
                    FROM pg_stat_activity WHERE backend_type = 'client backend' GROUP BY 1) a) AS apps,
               (SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'client backend')::int AS total,
               (SELECT count(*) FROM pg_stat_activity
                 WHERE backend_type = 'client backend' AND state = 'active')::int AS active,
               (SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock')::int AS lock_waits,
               (SELECT count(*) FROM pg_locks WHERE NOT granted)::int AS ungranted,
               current_setting('max_connections')::int AS max_connections,
               d.xact_commit::float8 AS commits, d.xact_rollback::float8 AS rollbacks,
               d.deadlocks::float8 AS deadlocks, d.tup_inserted::float8 AS inserted,
               d.tup_updated::float8 AS updated, d.temp_files::float8 AS temp_files,
               extract(epoch FROM clock_timestamp())::float8 AS at
          FROM pg_stat_database d WHERE d.datname = current_database()`)
    ).rows[0];
  const loop = (async () => {
    while (!stop) {
      try {
        samples.push(await read());
      } catch (err) {
        samples.push({ error: String(err?.message ?? err).slice(0, 120) });
      }
      await sleep(1_000);
    }
  })();
  return {
    async finish() {
      stop = true;
      await loop;
      const ok = samples.filter((s) => !s.error);
      const first = ok[0];
      const last = ok.at(-1);
      const span = last && first ? last.at - first.at : 0;
      const peakApps = {};
      for (const s of ok) {
        for (const [app, n] of Object.entries(s.apps ?? {})) {
          peakApps[app] = Math.max(peakApps[app] ?? 0, Number(n));
        }
      }
      let peakTps = 0;
      for (let i = 1; i < ok.length; i += 1) {
        const dt = ok[i].at - ok[i - 1].at;
        if (dt > 0) peakTps = Math.max(peakTps, (ok[i].commits - ok[i - 1].commits) / dt);
      }
      const delta = (k) => (last && first ? last[k] - first[k] : 0);
      return {
        samples: ok.length,
        sampleErrors: samples.length - ok.length,
        maxConnections: first?.max_connections ?? 0,
        peakConnections: Math.max(0, ...ok.map((s) => s.total)),
        peakActive: Math.max(0, ...ok.map((s) => s.active)),
        peakLockWaits: Math.max(0, ...ok.map((s) => s.lock_waits)),
        lockWaitSamples: ok.filter((s) => s.lock_waits > 0).length,
        peakUngranted: Math.max(0, ...ok.map((s) => s.ungranted)),
        peakByApp: peakApps,
        tpsAvg: span > 0 ? Math.round(delta("commits") / span) : 0,
        tpsPeak: Math.round(peakTps),
        rollbacks: delta("rollbacks"),
        deadlocks: delta("deadlocks"),
        insertedPerS: span > 0 ? Math.round(delta("inserted") / span) : 0,
        updatedPerS: span > 0 ? Math.round(delta("updated") / span) : 0,
        tempFiles: delta("temp_files"),
      };
    },
  };
}

async function load() {
  const { createDb, sql } = await import("/app/node_modules/@kaiju/db/dist/index.js");
  const database = createDb(process.env.KAIJU_DATABASE_URL, {
    max: 1,
    applicationName: "kaiju-load",
  });
  const rec = recorder();
  const members = [];
  for (const user of config.users) {
    const c = client(user.ip);
    const signin = await c.signIn(user.email);
    if (signin.status !== 200) throw new Error(`sign-in ${user.key}: ${signin.status}`);
    await c.useTeam(config.teamIds[user.team]);
    members.push({ user, c });
  }
  out("members", members.length);
  // Warm-up (not measured): wakes each member's sandbox and checks the stub model answers.
  const warm = await Promise.all(
    members.map(async ({ user, c }) => {
      const thread = await c.call("POST", "/v1/threads", { title: `load ${user.key} warm-up` });
      return turn(rec, c, thread.json.thread_id, `warm-up: kaiju-long-answer=2`, false);
    }),
  );
  out("warm_ok", warm.filter((w) => w.ok).length);
  for (const [i, w] of warm.entries()) if (!w.ok) out(`warm_failed_${members[i].user.key}`, w.why);
  // Abort unless every warm-up was answered by the stub (never load a real, possibly paid, model).
  if (warm.some((w) => !w.ok)) {
    out("aborted", "warm-up not answered by the stub model");
    return;
  }

  const db = sampler(database, sql);
  const started = performance.now();
  const deadline = started + config.durationS * 1_000;
  const rampMs = (config.rampS ?? 10) * 1_000;
  const total = members.length * config.sessions;
  const sessions = [];
  let n = 0;
  for (const { user, c } of members) {
    sessions.push(sidebar(rec, c, deadline));
    for (let s = 1; s <= config.sessions; s += 1) {
      const delay = (rampMs * n) / total;
      n += 1;
      sessions.push(sleep(delay).then(() => session(rec, c, user.key, s, deadline)));
    }
  }
  const turns = (await Promise.all(sessions)).reduce((a, t) => a + (t ?? 0), 0);
  out("not_stub", notStub);
  const elapsedS = Math.round((performance.now() - started) / 1000);
  const dbFacts = await db.finish();
  await database.close();
  const summary = rec.summary();
  const errors = Object.values(summary.errors).reduce((a, e) => a + e.count, 0);
  out("sessions", total);
  out("turns", turns);
  out("completed", summary.terminals["run.completed"] ?? 0);
  out("errors", errors);
  out("elapsed_s", elapsedS);
  for (const [name, l] of Object.entries(summary.latency)) {
    out(`p95_${name}`, l.p95);
    console.log(`latency ${name} n=${l.n} p50=${l.p50} p95=${l.p95} p99=${l.p99} max=${l.max}`);
  }
  for (const [kind, e] of Object.entries(summary.errors)) {
    console.log(
      `error ${JSON.stringify(kind)} count=${e.count} sample=${JSON.stringify(e.sample ?? "")}`,
    );
  }
  out("max_connections", dbFacts.maxConnections);
  out("peak_connections", dbFacts.peakConnections);
  out("peak_lock_waits", dbFacts.peakLockWaits);
  out("deadlocks", dbFacts.deadlocks);
  out("tps_avg", dbFacts.tpsAvg);
  console.log(
    `result=${JSON.stringify({ config: publicConfig(), turns, elapsedS, ...summary, db: dbFacts })}`,
  );
}

/** The config without credentials, for the result record. */
function publicConfig() {
  const { owner: _owner, password: _password, users, ...rest } = config;
  return { ...rest, members: users.length };
}

const MODES = { stub, fixtures, load, cleanup };
const run = MODES[config.mode];
if (!run) {
  console.error(`unknown mode ${config.mode}`);
  process.exit(2);
}
try {
  await run();
  setTimeout(() => process.exit(0), 200).unref();
} catch (err) {
  console.error(`load ${config.mode} failed: ${err instanceof Error ? err.stack : String(err)}`);
  process.exit(1);
}
