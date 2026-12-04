import { randomBytes } from "node:crypto";
import { chmod, chown, mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { removeRuntimeDir } from "../models/runtime-dir.js";
import { ExecRelay } from "../exec/relay.js";
import { executorEnv, startExecutor } from "../exec/spawn-executor.js";
import { partnerOf, type PiIdentities, type PiIdentity } from "../pi/identities.js";
import type { PiProcess } from "../pi/pi-process.js";

/**
 * How a thread's Pi gets its tool executor (KOBE-167): the relay on Pi's fd 5 and the executor it
 * starts lazily as the identity's partner uid. Kept out of thread.ts, which only wires it in.
 */
export interface ExecWiring {
  /** `dist/exec/executor/main.js`, readable by every partner uid. */
  readonly executorEntry: string;
  /** The Node binary that runs it. */
  readonly nodeBin: string;
}

/**
 * The directory for what the executor's commands may read but Pi must not (the egress token): next
 * to the runtime directory, the agent's own with the *partner's* group, 2750, so only the
 * partner uid reads it and nobody can write it but the agent. The runtime directory stays
 * the Pi's group alone: the partner never reaches `agent/` or `model.json` (KOBE-166).
 */
export async function prepareToolDir(runtimeDir: string, identity: PiIdentity): Promise<string> {
  const dir = `${runtimeDir}-tool`;
  await mkdir(dir, { mode: 0o700 });
  await chown(dir, -1, partnerOf(identity).gid);
  await chmod(dir, 0o2750);
  return dir;
}

export interface PrivateDirOptions {
  /** True (default) when the tools are another uid (the executor); false: they share Pi's uid. */
  readonly partner?: boolean;
  /** Test seam: the output dir's group (default: the identity's partner's group). */
  readonly partnerGid?: number;
  /** Test seam: the next candidate directory name (default: 128 random bits). */
  readonly newName?: () => string;
}

const randomName = (): string => `${PI_PRIVATE_PREFIX}${randomBytes(16).toString("hex")}`;
const NAME_ATTEMPTS = 8;

/**
 * Create a fresh directory under `base` with a name nobody can guess. `base` is the sticky scratch
 * volume, which a tool may list and write: a derivable name (the runtime dir's) let a tool
 * pre-create it so another thread's Pi failed to start (KOBE-235). A name that exists anyway
 * (squatted or a collision) is never reused: retry with a fresh one.
 */
async function makeUnguessableDir(base: string, newName: () => string): Promise<string> {
  for (let attempt = 0; attempt < NAME_ATTEMPTS; attempt += 1) {
    const dir = path.join(base, newName());
    try {
      await mkdir(dir, { mode: 0o700 });
      return dir;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new Error(`could not create a private directory under ${base} (names kept existing)`);
}

export interface PiPrivateDirs {
  readonly root: string;
  readonly home: string;
  readonly tmp: string;
  /**
   * KOBE-882, with the executor only: the tools' copies of Pi's output files (kaiju-exec
   * spill.ts). Agent-owned with the partner's group, 2770: the partner uid writes and reads its
   * files there, Pi's uid and every other thread's uid cannot enter.
   */
  readonly out?: string;
}

/** Name prefix of Pi's private directories under the scratch volume (swept at agent start). */
export const PI_PRIVATE_PREFIX = "kaiju-pi-";

/**
 * Pi's own HOME and TMPDIR once its tools are another uid (KOBE-196): Pi loads code from both
 * (jiti's transpile cache in `$TMPDIR/jiti`, Node's `$HOME/.node_modules`), so neither may be
 * writable by the partner uid, and `kaiju-reclaim` must not hand them to the workspace group (they
 * are deleted before it runs). They live on the scratch volume (`base`, the pod's /tmp, sized for
 * tool output) and not on the small runtime volume the model file and egress token share: the bash
 * tool's "full output" logs land in this TMPDIR and are unbounded. `base` is a sticky directory, so
 * no other uid can rename or remove them. Agent-owned with the Pi's group: the root 2755, `home`
 * 2770 (the partner cannot even read it), `tmp` 2775 (the partner may read, never write: the
 * "Full output" files must stay readable to the read tool). The partner's HOME and TMPDIR stay the
 * shared ones. Pi writes those files owner-only (0600) since Pi 1.4, so the tools could not open
 * them after all (KOBE-882): kaiju-exec copies each one into `out` (2770, agent with the
 * *partner's* group) as the partner uid, and the result names the copy. `out` sits inside the
 * private root, so it goes with it when the Pi exits, before the reclaim opens anything to the
 * workspace group, and no other thread's uid can enter it.
 *
 * KOBE-228: the same directories without the executor (`partner: false`), where the tools are Pi's
 * own uid and mode 2770 keeps every other thread's uid out; the tools get the shared HOME/TMPDIR
 * through `KAIJU_TOOL_HOME`/`KAIJU_TOOL_TMPDIR` (the BASH_ENV script). Same uid means a tool of the
 * same thread can still reach them; see docs/ledger/KOBE-228.md.
 */
export async function preparePiPrivateDirs(
  base: string,
  identity: PiIdentity | undefined,
  options: PrivateDirOptions = {},
): Promise<PiPrivateDirs> {
  const partner = options.partner ?? true;
  // Without a partner uid (KOBE-228) the tools are Pi's own uid: nothing is shared with them, and
  // other threads' uids (and the workspace group) get no access at all. Without any identity the
  // directories are the agent's alone (0700).
  const modes =
    identity === undefined
      ? ([0o700, 0o700, 0o700] as const)
      : partner
        ? ([0o2755, 0o2770, 0o2775] as const)
        : ([0o2770, 0o2770, 0o2770] as const);
  const root = await makeUnguessableDir(base, options.newName ?? randomName);
  const dirs = { root, home: path.join(root, "home"), tmp: path.join(root, "tmp") };
  const gid = identity?.gid;
  const entries: [string, number, number | undefined][] = [
    [root, modes[0], gid],
    [dirs.home, modes[1], gid],
    [dirs.tmp, modes[2], gid],
  ];
  const out = partner ? path.join(root, "out") : undefined;
  if (out !== undefined) {
    const outGid =
      identity === undefined ? undefined : (options.partnerGid ?? partnerOf(identity).gid);
    entries.push([out, identity === undefined ? 0o700 : 0o2770, outGid]);
  }
  for (const [dir, mode, group] of entries) {
    if (dir !== root) await mkdir(dir, { mode: 0o700 });
    if (group !== undefined) await chown(dir, -1, group);
    await chmod(dir, mode);
  }
  return out === undefined ? dirs : { ...dirs, out };
}

/** What an earlier agent left under `base` (it died before its Pi exited); best effort. */
export async function sweepPiPrivateDirs(
  base: string,
  identities: PiIdentities | undefined,
): Promise<number> {
  let removed = 0;
  for (const name of await readdir(base).catch(() => [] as string[])) {
    if (!name.startsWith(PI_PRIVATE_PREFIX)) continue;
    const ok = await removeRuntimeDir(path.join(base, name), identities).then(
      () => true,
      () => false,
    );
    if (ok) removed += 1;
  }
  return removed;
}

export interface OpenRelayOptions {
  readonly pi: PiProcess;
  readonly wiring: ExecWiring;
  /** Pi's launch environment: the tools get the same allow-list from it. */
  readonly launchEnv: Readonly<Record<string, string>>;
  /** The egress variables (BASH_ENV and friends) the tools are meant to have. */
  readonly egress: Readonly<Record<string, string>>;
  readonly cwd: string;
  readonly runAs?: { readonly identities: PiIdentities; readonly identity: PiIdentity } | undefined;
  readonly onDiagnostic: (message: string) => void;
}

/** The relay between Pi's fd 5 and a lazily started executor. Throws when Pi has no fd 5. */
export function openRelay(options: OpenRelayOptions): ExecRelay {
  const channel = options.pi.execControl;
  if (channel === undefined) throw new Error("Pi was started without the exec channel");
  const env = executorEnv(options.launchEnv, options.egress);
  return new ExecRelay({
    channel,
    startExecutor: () =>
      startExecutor({
        nodeBin: options.wiring.nodeBin,
        entry: options.wiring.executorEntry,
        env,
        cwd: options.cwd,
        runAs: options.runAs,
        onDiagnostic: options.onDiagnostic,
      }),
    onDiagnostic: options.onDiagnostic,
  });
}

/** Paired identities are the only way the executor gets a uid of its own; refuse anything else. */
export function assertPaired(identities: PiIdentities | undefined): void {
  if (identities !== undefined && !identities.paired) {
    throw new Error("the tool executor needs paired (partner) uids, which this pod does not have");
  }
}
