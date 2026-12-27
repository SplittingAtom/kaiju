import * as piCodingAgent from "@earendil-works/pi-coding-agent";
import type { ExecTransport } from "./client.js";
import { connect } from "./connect.js";
import { tmpdir } from "node:os";
import { OUTPUT_DIR_ENV, TOOL_HOME_ENV } from "./protocol.js";
import { PI_OUTPUT_FILES, resourceResult, type ResourceEvent } from "./resources.js";
import { handOverSpills, outputFilesIn, type SpillDirs, type ToolResultLike } from "./spill.js";
import { registerExecTools, type ExtensionApiLike, type PiToolFactories } from "./tools.js";

/**
 * kaiju-exec: the Pi 1.0.x extension that makes Pi's seven built-in tools run somewhere other than
 * Pi (KOBE-167, docs/design/paired-tool-uid.md option B). Every call goes through kaiju-policy first
 * (the last extension, so it checks the call before this extension's `execute` runs), then over
 * fd 5 (`KAIJU_EXEC_FD`) to kaiju-sandbox-agent, which relays it to an executor process running as
 * the Pi identity's partner uid. The extension itself never touches the file system or starts a
 * process for a tool; the one file access it makes is reading (and then deleting) Pi's own output
 * files to hand them to the tools (KOBE-882, spill.ts).
 *
 * Fail closed: it is loaded only when the agent wants the tools routed. Loaded without a usable
 * channel it still registers all seven tools, each failing with an explanation, because registering
 * nothing would leave Pi's local built-ins in place.
 *
 * Self-contained by design: node builtins, Pi's own package (resolved by Pi's loader) and files in
 * this directory, because the image ships it on its own (root-owned, read-only,
 * `/opt/kaiju/pi-extensions/kaiju-exec`). It holds no credential and no address: the channel is its
 * only way out. The channel is opened once per Pi process (module scope).
 */
let transport: ExecTransport | undefined;
let homes: { piHome: string; toolHome: string } | undefined;
let spillDirs: SpillDirs | undefined;

export default function kaijuExec(pi: ExtensionApiLike): void {
  transport ??= connect(process.env, (message) => process.stderr.write(`${message}\n`));
  // Read once and removed, like the fd variable: tools must not see it.
  const toolHome = process.env[TOOL_HOME_ENV];
  Reflect.deleteProperty(process.env, TOOL_HOME_ENV);
  const piHome = process.env.HOME;
  if (toolHome !== undefined && piHome !== undefined) homes ??= { piHome, toolHome };
  // KOBE-882: Pi's output files (full text of a truncated result) go to the tools' output dir.
  const outDir = process.env[OUTPUT_DIR_ENV];
  Reflect.deleteProperty(process.env, OUTPUT_DIR_ENV);
  if (outDir !== undefined && outDir.startsWith("/")) spillDirs ??= { piTmp: tmpdir(), outDir };
  registerExecTools(
    pi,
    transport,
    piCodingAgent as unknown as PiToolFactories,
    process.cwd(),
    homes,
  );
  // KOBE-1144/1145: connector resource results (images for a text-only model, capped listings),
  // registered first so the output files they write are handed over below like Pi's own.
  pi.on?.("tool_result", (event, ctx) =>
    resourceResult(event as ResourceEvent, ctx, PI_OUTPUT_FILES),
  );
  const dirs = spillDirs;
  const channel = transport;
  if (dirs !== undefined) {
    // KOBE-888: the output files already there when a call starts are never that call's.
    const before = new Map<string, ReadonlySet<string> | undefined>();
    const idOf = (event: unknown) => (event as { toolCallId?: unknown }).toolCallId;
    pi.on?.("tool_call", async (event) => {
      const id = idOf(event);
      if (typeof id === "string") before.set(id, await outputFilesIn(dirs.piTmp));
      return undefined;
    });
    pi.on?.("tool_result", (event) => {
      const id = idOf(event);
      const started = typeof id === "string" ? before.get(id) : undefined;
      if (typeof id === "string") before.delete(id);
      return handOverSpills(event as ToolResultLike, channel, dirs, started);
    });
    // A call blocked before it ran gets no tool_result.
    pi.on?.("tool_execution_end", (event) => {
      const id = idOf(event);
      if (typeof id === "string") before.delete(id);
      return undefined;
    });
  }
}
