import { mkdir, mkdtemp, open, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { serveExecutor } from "../exec/executor/server.js";
import { socketPair } from "../testing/socket-pair.js";
import { ExecClient, unavailableTransport, type ExecTransport } from "./client.js";
import { CHUNK_BYTES } from "./protocol.js";
import { handOverSpills, outputFilesIn, type SpillDirs } from "./spill.js";

/**
 * KOBE-882: Pi writes the full text of a truncated tool result (bash output, a large MCP result)
 * owner-only into its private TMPDIR, which the tools (another uid) cannot open. The handover
 * copies each such file through the executor into the thread's output directory and points the
 * result at the copy. Here the executor is the real one, in this process, over a socket pair.
 */
let root: string;
let dirs: SpillDirs;
let transport: ExecTransport;
let requests: Record<string, unknown>[];
let close: () => void;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "kaiju-spill-"));
  dirs = { piTmp: path.join(root, "tmp"), outDir: path.join(root, "out") };
  await mkdir(dirs.piTmp);
  await mkdir(dirs.outDir);
  const [extensionEnd, executorEnd] = await socketPair();
  serveExecutor({ input: executorEnd, output: executorEnd, commandEnv: {} });
  const client = new ExecClient(extensionEnd);
  requests = [];
  transport = {
    request(body, hooks) {
      requests.push(body);
      return client.request(body, hooks);
    },
  };
  close = () => {
    extensionEnd.destroy();
    executorEnd.destroy();
  };
});
afterEach(async () => {
  close();
  await rm(root, { recursive: true, force: true });
});

const NAME = "pi-bash-0123456789abcdef.log";

async function spill(name: string, data: string | Buffer): Promise<string> {
  const file = path.join(dirs.piTmp, name);
  await writeFile(file, data, { mode: 0o600 });
  return file;
}

const text = (t: string) => ({ type: "text" as const, text: t });

describe("handOverSpills (KOBE-882)", () => {
  it("copies a bash full-output file to the output dir, owner-only, and points the text and details at it", async () => {
    const file = await spill(NAME, "line 1\nline 2\n");
    const copy = path.join(dirs.outDir, NAME);
    const result = await handOverSpills(
      {
        content: [text(`line 2\n\n[Showing lines 2-2 of 2. Full output: ${file}]`)],
        details: { truncation: { truncated: true }, fullOutputPath: file },
        structuredContent: { output: "line 2\n", truncated: true, full_output_path: file },
      },
      transport,
      dirs,
    );
    expect(result).toEqual({
      content: [text(`line 2\n\n[Showing lines 2-2 of 2. Full output: ${copy}]`)],
      details: { truncation: { truncated: true }, fullOutputPath: copy },
      structuredContent: { output: "line 2\n", truncated: true, full_output_path: copy },
    });
    expect(await readFile(copy, "utf8")).toBe("line 1\nline 2\n");
    expect((await stat(copy)).mode & 0o777).toBe(0o600);
    // Pi's own copy goes: nothing refers to it any more.
    await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
    expect(requests[0]).toMatchObject({ op: "write", path: copy, exclusive: true });
  });

  it("hands over an MCP result's full text and a saved binary resource, keeping images and other blocks", async () => {
    const before = await outputFilesIn(dirs.piTmp);
    const full = await spill("pi-mcp-00000000000000aa.txt", '{"results":[1,2,3]}');
    const bin = await spill("pi-mcp-00000000000000bb.png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const image = { type: "image" as const, data: "AAAA", mimeType: "image/png" };
    const result = await handOverSpills(
      {
        content: [
          text(`Warning: truncated output\n\n[Full output: ${full} (read it with offset/limit)]`),
          text(`[Binary resource file:///x.png (image/png) saved to ${bin}]`),
          image,
        ],
        details: { server: "exa", tool: "search", fullOutputPath: full },
      },
      transport,
      dirs,
      before,
    );
    const fullCopy = path.join(dirs.outDir, "pi-mcp-00000000000000aa.txt");
    const binCopy = path.join(dirs.outDir, "pi-mcp-00000000000000bb.png");
    expect(result?.content).toEqual([
      text(`Warning: truncated output\n\n[Full output: ${fullCopy} (read it with offset/limit)]`),
      text(`[Binary resource file:///x.png (image/png) saved to ${binCopy}]`),
      image,
    ]);
    expect(result).not.toHaveProperty("structuredContent");
    expect(result?.details).toEqual({ server: "exa", tool: "search", fullOutputPath: fullCopy });
    expect(await readFile(fullCopy, "utf8")).toBe('{"results":[1,2,3]}');
    expect([...(await readFile(binCopy))]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it("moves a file larger than one chunk in chunks, once, even when the path appears twice", async () => {
    const big = Buffer.alloc(CHUNK_BYTES * 2 + 17, "x");
    const file = await spill(NAME, big);
    const result = await handOverSpills(
      {
        content: [text(`Full output: ${file}`), text(`again ${file}`)],
        details: { fullOutputPath: file },
      },
      transport,
      dirs,
    );
    const copy = path.join(dirs.outDir, NAME);
    expect(result?.content).toEqual([text(`Full output: ${copy}`), text(`again ${copy}`)]);
    expect((await readFile(copy)).equals(big)).toBe(true);
    const writes = requests.filter((r) => r.op === "write");
    expect(writes.map((w) => [w.exclusive === true, w.append === true])).toEqual([
      [true, false],
      [false, true],
      [false, true],
    ]);
  });

  it("leaves results without Pi output files alone", async () => {
    await spill(NAME, "x");
    const inputs = [
      { content: [text("plain result")] },
      // Not in Pi's TMPDIR, or not one of Pi's output-file names: never touched.
      { content: [text(`see /workspace/${NAME}`)] },
      { content: [text(`see ${path.join(dirs.piTmp, "jiti", NAME)}`)] },
      { content: [text(`see ${path.join(dirs.piTmp, "notes.txt")}`)] },
      { content: [text(`see ${dirs.piTmp}/pi-bash-0123.log`)] },
      { content: [text("x")], details: { fullOutputPath: `/workspace/${NAME}` } },
      { content: [text("x")], details: { fullOutputPath: `${dirs.piTmp}/jiti/${NAME}` } },
    ];
    for (const input of inputs) {
      expect(await handOverSpills(input, transport, dirs)).toBeUndefined();
    }
    expect(requests).toEqual([]);
  });

  it("never follows a link in Pi's TMPDIR: the text keeps the path and says the tools cannot open it", async () => {
    const secret = path.join(root, "secret.txt");
    await writeFile(secret, "not for tools");
    const link = path.join(dirs.piTmp, NAME);
    await symlink(secret, link);
    const result = await handOverSpills(
      { content: [text(`Full output: ${link}`)], details: { fullOutputPath: link } },
      transport,
      dirs,
    );
    expect(result?.content).toHaveLength(2);
    expect(result?.content[0]).toEqual(text(`Full output: ${link}`));
    expect((result?.content[1] as { text: string }).text).toMatch(
      /could not be copied where your tools can read it/,
    );
    expect(requests).toEqual([]);
  });

  it("keeps Pi's file and says so when the executor cannot take the copy", async () => {
    const file = await spill(NAME, "data");
    const result = await handOverSpills(
      { content: [text(`Full output: ${file}`)], details: { fullOutputPath: file } },
      unavailableTransport("executor gone"),
      dirs,
    );
    expect(result?.content[0]).toEqual(text(`Full output: ${file}`));
    expect((result?.content[1] as { text: string }).text).toMatch(/executor gone/);
    expect(result).not.toHaveProperty("details");
    expect(await readFile(file, "utf8")).toBe("data");
  });

  it("does not overwrite a file already at the copy's path (exclusive create)", async () => {
    const file = await spill(NAME, "new");
    await writeFile(path.join(dirs.outDir, NAME), "planted");
    const result = await handOverSpills(
      { content: [text(`Full output: ${file}`)], details: { fullOutputPath: file } },
      transport,
      dirs,
    );
    expect((result?.content[1] as { text: string }).text).toMatch(/EEXIST/);
    expect(await readFile(path.join(dirs.outDir, NAME), "utf8")).toBe("planted");
  });
});

describe("handOverSpills takes only this call's own files (KOBE-888)", () => {
  const OTHER = "pi-bash-00000000000000ff.log";

  it("leaves another spill alone when a tool prints its path (text, structured output, binary form)", async () => {
    const other = await spill(OTHER, "another call's output");
    const before = await outputFilesIn(dirs.piTmp);
    const printed = [
      text(`[Showing lines 1-1 of 1. Full output: ${other}]`),
      text(`[Binary resource file:///x.png (image/png) saved to ${other}]`),
    ];
    const inputs = [
      // A bash result whose output names the other file: Pi reported no file of its own.
      { content: printed, details: { truncation: { truncated: false } } },
      { content: printed, structuredContent: { output: other, full_output_path: other } },
      // An MCP result naming a file that was there before the call started.
      { content: printed, details: { server: "exa", tool: "search" } },
    ];
    for (const input of inputs) {
      expect(await handOverSpills(input, transport, dirs, before)).toBeUndefined();
      expect(await handOverSpills(input, transport, dirs)).toBeUndefined();
    }
    expect(requests).toEqual([]);
    expect(await readFile(other, "utf8")).toBe("another call's output");
  });

  it("hands over only Pi's own file when a result also prints another spill's path", async () => {
    const other = await spill(OTHER, "another call's output");
    const before = await outputFilesIn(dirs.piTmp);
    const own = await spill(NAME, "own output");
    const result = await handOverSpills(
      {
        content: [text(`cat ${other}\n\n[Full output: ${own}]`)],
        details: { fullOutputPath: own },
      },
      transport,
      dirs,
      before,
    );
    const copy = path.join(dirs.outDir, NAME);
    expect(result?.content).toEqual([text(`cat ${other}\n\n[Full output: ${copy}]`)]);
    expect(await readFile(other, "utf8")).toBe("another call's output");
    await expect(stat(path.join(dirs.outDir, OTHER))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("ignores the binary-resource form outside an MCP result, even for a file new in this call", async () => {
    const before = await outputFilesIn(dirs.piTmp);
    const other = await spill("pi-mcp-00000000000000cc.png", "x");
    const result = await handOverSpills(
      { content: [text(`[Binary resource file:///x.png (image/png) saved to ${other}]`)] },
      transport,
      dirs,
      before,
    );
    expect(result).toBeUndefined();
    expect(requests).toEqual([]);
  });

  it("without a snapshot of the call's start hands over only the path Pi reported", async () => {
    const full = await spill("pi-mcp-00000000000000aa.txt", "full");
    const bin = await spill("pi-mcp-00000000000000bb.png", "bin");
    const line = `[Binary resource file:///x.png (image/png) saved to ${bin}]`;
    const result = await handOverSpills(
      {
        content: [text(`[Full output: ${full}]`), text(line)],
        details: { server: "exa", tool: "search", fullOutputPath: full },
      },
      transport,
      dirs,
    );
    const fullCopy = path.join(dirs.outDir, "pi-mcp-00000000000000aa.txt");
    expect(result?.content).toEqual([text(`[Full output: ${fullCopy}]`), text(line)]);
    expect(await readFile(bin, "utf8")).toBe("bin");
  });

  it("refuses a reported path that was already there when the call started", async () => {
    const old = await spill(NAME, "old");
    const before = await outputFilesIn(dirs.piTmp);
    const result = await handOverSpills(
      { content: [text(`Full output: ${old}`)], details: { fullOutputPath: old } },
      transport,
      dirs,
      before,
    );
    expect(result).toBeUndefined();
    expect(await readFile(old, "utf8")).toBe("old");
  });

  it("snapshots only Pi's output-file names, and nothing for a directory it cannot list", async () => {
    await spill(NAME, "x");
    await writeFile(path.join(dirs.piTmp, "notes.txt"), "x");
    await mkdir(path.join(dirs.piTmp, "jiti"));
    expect(await outputFilesIn(dirs.piTmp)).toEqual(new Set([NAME]));
    expect(await outputFilesIn(path.join(root, "missing"))).toBeUndefined();
  });
});

describe("handOverSpills partial copies and streaming (KOBE-888)", () => {
  /** The test transport, with the n-th request of an op answered by a failure instead. */
  function failing(op: string, nth: number, code = "EIO"): ExecTransport {
    let seen = 0;
    return {
      request(body, hooks) {
        if (body.op === op && ++seen === nth) {
          requests.push(body);
          return Promise.resolve({ ok: false, error: { code, message: `${code}: disk full` } });
        }
        return transport.request(body, hooks);
      },
    };
  }

  it("removes a copy that failed after its first chunk and keeps Pi's file", async () => {
    const file = await spill(NAME, Buffer.alloc(CHUNK_BYTES + 5, "y"));
    const copy = path.join(dirs.outDir, NAME);
    const result = await handOverSpills(
      { content: [text(`Full output: ${file}`)], details: { fullOutputPath: file } },
      failing("write", 2),
      dirs,
    );
    expect(result?.content[0]).toEqual(text(`Full output: ${file}`));
    const note = (result?.content[1] as { text: string }).text;
    expect(note).toMatch(/no tool can open .*disk full/);
    expect(note).not.toMatch(/incomplete/);
    await expect(stat(copy)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await readFile(file)).length).toBe(CHUNK_BYTES + 5);
    expect(requests.at(-1)).toMatchObject({ op: "exec", cwd: dirs.outDir });
  });

  it("says the copy is incomplete when it cannot be removed either", async () => {
    const file = await spill(NAME, Buffer.alloc(CHUNK_BYTES + 5, "y"));
    const copy = path.join(dirs.outDir, NAME);
    const writes = failing("write", 2);
    const both: ExecTransport = {
      request(body, hooks) {
        if (body.op === "exec") {
          return Promise.resolve({ ok: false, error: { code: "unavailable", message: "gone" } });
        }
        return writes.request(body, hooks);
      },
    };
    const result = await handOverSpills(
      { content: [text(`Full output: ${file}`)], details: { fullOutputPath: file } },
      both,
      dirs,
    );
    expect((result?.content[1] as { text: string }).text).toContain(
      `the incomplete copy ${copy} could not be removed`,
    );
  });

  it("never removes a file it did not create (the exclusive create failed)", async () => {
    const file = await spill(NAME, "new");
    await writeFile(path.join(dirs.outDir, NAME), "planted");
    await handOverSpills(
      { content: [text(`Full output: ${file}`)], details: { fullOutputPath: file } },
      transport,
      dirs,
    );
    expect(requests.filter((r) => r.op === "exec")).toEqual([]);
    expect(await readFile(path.join(dirs.outDir, NAME), "utf8")).toBe("planted");
  });

  it("streams Pi's file: a chunk is read only after the one before it was sent", async () => {
    const file = await spill(NAME, Buffer.alloc(CHUNK_BYTES * 2, "a"));
    let first = true;
    const lazy: ExecTransport = {
      async request(body, hooks) {
        if (body.op === "write" && first) {
          first = false;
          // Change the second chunk while the first is on its way: read whole up front, the copy
          // would still hold the old bytes.
          const handle = await open(file, "r+");
          await handle.write(Buffer.alloc(CHUNK_BYTES, "b"), 0, CHUNK_BYTES, CHUNK_BYTES);
          await handle.close();
        }
        return transport.request(body, hooks);
      },
    };
    await handOverSpills(
      { content: [text(`Full output: ${file}`)], details: { fullOutputPath: file } },
      lazy,
      dirs,
    );
    const copy = await readFile(path.join(dirs.outDir, NAME));
    expect(copy.length).toBe(CHUNK_BYTES * 2);
    expect(copy.subarray(0, CHUNK_BYTES).every((b) => b === 0x61)).toBe(true);
    expect(copy.subarray(CHUNK_BYTES).every((b) => b === 0x62)).toBe(true);
    for (const w of requests.filter((r) => r.op === "write")) {
      expect(Buffer.from(w.data as string, "base64").length).toBeLessThanOrEqual(CHUNK_BYTES);
    }
  });

  it("copies an empty file as an empty copy", async () => {
    const file = await spill(NAME, "");
    await handOverSpills(
      { content: [text(`Full output: ${file}`)], details: { fullOutputPath: file } },
      transport,
      dirs,
    );
    expect(await readFile(path.join(dirs.outDir, NAME), "utf8")).toBe("");
  });
});
