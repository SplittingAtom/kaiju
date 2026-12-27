/**
 * Built-in tools Pi is not offered this run (KOBE-776): the server names them in
 * `run.start.config.hidden_tools` because the agent's allow list leaves them out and every call
 * would be refused. The agent passes them in `KAIJU_HIDDEN_TOOLS` (comma-separated); before each
 * prompt this removes them from Pi's active tools. kaiju-policy loads last, so this runs after the
 * memory and project hooks have set theirs. Only narrows what Pi lists: the server still decides
 * every call, and a Pi without the active-tools API just keeps offering them (they are refused).
 *
 * KOBE-1121: Pi 1.10 refuses the active-tools API while extensions load (it throws, and Pi exits),
 * so nothing is removed at load: the set is applied on `session_start`, before each prompt
 * (`input`), after the other extensions' `before_agent_start` (the MCP extension registers its
 * resource tools there, once its servers connect; kaiju-policy loads last, so its handler runs
 * after) and on each `turn_start` (a reconnecting server registers them again).
 */
export const HIDDEN_TOOLS_ENV = "KAIJU_HIDDEN_TOOLS";

/** The slice of Pi's `ExtensionAPI` this uses (structural). */
export interface ActiveToolsApiLike {
  on(event: (typeof SYNC_EVENTS)[number], handler: () => unknown): unknown;
  getActiveTools(): string[];
  setActiveTools(names: string[]): void;
}

const SYNC_EVENTS = ["session_start", "input", "before_agent_start", "turn_start"] as const;

const NAME = /^[a-z][a-z0-9_]{0,63}$/;

/** Reads (and removes) the variable; malformed names are ignored. */
export function hiddenToolsFrom(env: Record<string, string | undefined>): ReadonlySet<string> {
  const raw = env[HIDDEN_TOOLS_ENV];
  Reflect.deleteProperty(env, HIDDEN_TOOLS_ENV);
  if (raw === undefined || raw === "") return new Set();
  return new Set(raw.split(",").filter((name) => NAME.test(name)));
}

function isActiveToolsApi(pi: unknown): pi is ActiveToolsApiLike {
  const api = pi as Partial<ActiveToolsApiLike>;
  return (
    typeof api.on === "function" &&
    typeof api.getActiveTools === "function" &&
    typeof api.setActiveTools === "function"
  );
}

export function applyHiddenTools(pi: unknown, hidden: ReadonlySet<string>): void {
  if (hidden.size === 0 || !isActiveToolsApi(pi)) return;
  const sync = () => {
    const active = pi.getActiveTools();
    const kept = active.filter((name) => !hidden.has(name));
    if (kept.length !== active.length) pi.setActiveTools(kept);
  };
  for (const event of SYNC_EVENTS) pi.on(event, sync);
}
