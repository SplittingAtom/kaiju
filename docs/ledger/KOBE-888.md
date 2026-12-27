# KOBE-888: Spill handover hardening (KOBE-882 review LOWs): path source, partial copies, streaming

- **Status:** merged (PR #835)
- **Branch / worktree:** `kobe-888-spill-hardening` in `../Kaiju-wt888`
- **Depends on:** KOBE-882 (spill handover), KOBE-890 (Pi 1.6.1)

## Plan

Fix the three same-thread LOWs from the PR #794 security review in
`services/sandbox-agent/src/kaiju-exec/spill.ts`, keeping uid, permissions, exclusive create and
notes as they were.

## Decisions

- **Path source (LOW 1).** Paths are no longer found anywhere in the result text or JSON. A file
  is handed over only when Pi itself reports it and this call produced it:
  - `details.fullOutputPath`: Pi 1.6.1 sets it for truncated bash output (`core/tools/bash.js`
    `outputFileDetails`), MCP results (`convertMcpResult`) and MCP resource reads. Tool output never
    reaches `details`. MCP `structuredContent` is the server's own result, so it is only rewritten,
    never a source.
  - Binary MCP resources are named only in Pi's text `[Binary resource <uri> (<kind>) saved to
<path>]` (`pi-mcp/model-content.js`), so that form counts only in a result with Pi's MCP
    details (`server` and `tool`), and only when the call has a start snapshot.
  - kaiju-exec's `tool_call` handler (awaited by Pi before the tool runs) records which Pi output
    files are already in Pi's TMPDIR (`outputFilesIn`); a file already there is never this call's,
    even when reported. The entry goes at `tool_result`, or at `tool_execution_end` for a blocked
    call. The bash tool, the one tool that can list Pi's TMPDIR, can now only reach the path Pi
    put in its details, so printing another call's path (sequential or parallel) does nothing.
- **Partial copies (LOW 2).** If any chunk after the exclusive create fails (executor error or a
  read error on Pi's file), the copy is removed as the tool uid through the existing `exec` op
  (`rm -f -- '<path>'`, cwd the output dir; the path is outDir plus a name matching Pi's pattern,
  single-quoted anyway). No new executor op. A failed exclusive create (EEXIST) never removes
  anything. If the removal fails too, the note adds "the incomplete copy <path> could not be
  removed".
- **Streaming (LOW 3).** Pi's file is read through the same `O_NOFOLLOW` handle with the same
  checks (regular, own uid, ≤ 64 MiB), one `CHUNK_BYTES` (1 MiB) chunk at a time, each sent before
  the next is read, up to the size seen at open. An empty file still gets an empty copy.
- `test-image.sh`'s KOBE-882 probe now passes the details Pi's `convertMcpResult` returns
  (`fullOutputPath`) along with the text, since text alone no longer counts.

## Docs

`docs/guide/for-agents/working-in-a-sandbox.md` "Truncated tool output": one sentence on the new
note naming an incomplete copy. Everything else an agent sees is unchanged (same paths, same
failure note); nothing a member or admin sees changes.

## Evidence (acceptance criteria → test or command output)

- **ac-1** (path source): `kaiju-exec/spill.test.ts` "handOverSpills takes only this call's own
  files (KOBE-888)": a tool printing another spill's path (text, structured output, binary form;
  with and without a snapshot) leaves it alone; only Pi's own file moves when both appear; binary
  form ignored outside MCP results; reported path older than the call refused; snapshot lists only
  Pi's names. Real Pi 1.6.1: `kaiju-exec.real-pi.test.ts` "KOBE-888: a tool printing another
  spill's path neither copies nor deletes it" (and the KOBE-882 bash end-to-end still passes).
- **ac-2** (partial copies): same file, "removes a copy that failed after its first chunk and keeps
  Pi's file", "says the copy is incomplete when it cannot be removed either", "never removes a file
  it did not create".
- **ac-3** (streaming): "streams Pi's file: a chunk is read only after the one before it was sent"
  (the second chunk is changed while the first is in flight and the copy holds the new bytes;
  every write ≤ 1 MiB), "copies an empty file as an empty copy".
- All 8 new unit tests failed against the previous `spill.ts`. Image check: `sandbox-image.yml`
  on the PR (KOBE-882 spill probe).
