# KOBE-882: Large MCP results spilled to Pi's private /tmp are unreadable by the agent's tools

- **Status:** merged (PR #794)
- **Branch / worktree:** `kobe-882-spill-file` in `../Kaiju-wt882`
- **Depends on:** KOBE-71, KOBE-166/167 (partner uid + executor), KOBE-196 (Pi's private TMPDIR)

## Root cause

Pi 1.4 writes every "output file" (`utils/output-files.js`: `pi-bash-<hex>.log` for truncated
bash output, `pi-mcp-<hex>.txt` for a truncated MCP result, `pi-mcp-<hex>.<ext>` for a binary MCP
resource) into `os.tmpdir()` with mode **0600**. With the executor on, Pi's TMPDIR is its private
`/tmp/kaiju-pi-<hash>/tmp` (2775, KOBE-196) and every tool runs as the partner uid
`kaiju-tool-<n>`, the routed `read` tool included. So the file was unreadable to all of them, not
only bash/python: the KOBE-196 comment ("tmp 2775 … Full output files must stay readable to the read
tool") assumed group/other-readable files, which Pi 1.4 no longer writes.

## Decision: copy to a per-thread tool-only dir (not "use Pi's read tool")

Pointing the model at Pi's `read` does not work here: with the executor, `read` is kaiju-exec's
routed tool and runs as the partner uid too. Making it work would mean a read path that runs as
**Pi's** uid on model-chosen paths (a new confused-deputy surface across the KOBE-167 split), and
bash/python (what the model reached for in the incident) would still fail. Chosen instead:

- `preparePiPrivateDirs` (executor on) also makes `<private root>/out`: agent-owned, the
  **partner's** group, 2770. Only the agent and that thread's tool uid can enter it; Pi's uid and
  every other thread's uids cannot.
- kaiju-exec registers a `tool_result` handler (`kaiju-exec/spill.ts`). For each Pi output-file
  path in the result (text, details, structuredContent) that lies directly in Pi's TMPDIR and
  matches Pi's name pattern, Pi's process reads it (`O_NOFOLLOW`, regular file, own uid, ≤ 64 MiB)
  and sends it over the existing exec channel as a `write` with the new `exclusive` flag: the
  executor (partner uid) creates `out/<same name>` with `O_CREAT|O_EXCL|O_NOFOLLOW`, mode 0600.
  The result is rewritten to name the copy and Pi's file is deleted. On failure the path stays and
  a note tells the model no tool can open it.
- `out` lives inside the private root, so it is removed with it when Pi exits, **before** the
  reclaim opens the uid's files to the workspace group: copies never become group-readable.
  `removeRuntimeDir`'s fallback now also runs as the partner first (a tool could leave owner-only
  dirs in `out`).
- Nothing new is reachable by anyone: the data is this thread's tool result, the copy is this
  thread's tool uid's, Pi gains no access, the executor gains one flag on an op it already had.
- The path goes to Pi as `KAIJU_EXEC_OUTPUT_DIR` (read once, removed, like `KAIJU_EXEC_TOOL_HOME`).
  No change to Pi's code or node_modules.

## Other Pi spill/truncation paths

- **bash tool** (`core/tools/bash.js` → `OutputAccumulator` → `pi-bash-*.log`): spilled in Pi's
  process (only the command runs in the executor), same bug; handled by the same hook.
- **MCP** text and binary resources (`extensions/mcp/tools.js`): handled.
- **read / grep / find / ls truncation:** no file, only "use offset=N" notices; unaffected.
- **codemode** (`pi-codemode-*`): not loaded (`--no-extensions`); the hook would cover it anyway.
- **`user_bash` / RPC `bash`** (`core/bash-executor.js`): spills in Pi, but the server never sends
  RPC bash and `!` commands do not exist in RPC mode; not reachable.
- **Executor off** (KOBE-228): tools are Pi's own uid and read its 0600 files; kaiju-exec is not
  loaded, nothing changes.

## Docs

`docs/guide/for-agents/working-in-a-sandbox.md`: new "Truncated tool output" item (the path, any
tool may open it, thread-only, gone with the agent process, what the failure note means).

## Evidence (acceptance criteria → test or command output)

- **ac-1** reproduced: image check "KOBE-882: a spilled MCP result…" spills through Pi's own
  `limitMcpContent` as uid 2000 into the private TMPDIR; `before=denied` (uid 3000 `cat` fails).
- **ac-2** same check: copy `owner=3000:600`, `cat`, `python3 json.load` and the executor's
  `read` op (what the routed `read` tool uses) all succeed as uid 3000. Real Pi end to end:
  `kaiju-exec.real-pi.test.ts` "KOBE-882" (bash `seq 1 100000` → `Full output: …/out/pi-bash-*.log`,
  `wc -l` on it gives 100000, Pi's copy gone). Unit: `kaiju-exec/spill.test.ts` (bash + MCP text,
  binary resource, details/structuredContent, chunking, links refused, executor failure, EEXIST).
- **ac-3** same image check: `other_tool=denied other_tool_dir=denied other_pi=denied own_pi=denied`;
  `removed=yes` (the agent removes the root with the copies). All KOBE-71/166 image checks green.
  Executor: `exec/executor/server.test.ts` (exclusive create 0600 under umask 002, refuses existing
  file / link / dangling link, invalid flag combos). Dirs: `threads/exec-wiring.test.ts`.
- **ac-4** paths above; guide updated.
