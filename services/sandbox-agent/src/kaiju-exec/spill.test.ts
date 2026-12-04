import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { serveExecutor } from "../exec/executor/server.js";
import { socketPair } from "../testing/socket-pair.js";
import { ExecClient, unavailableTransport, type ExecTransport } from "./client.js";
import { CHUNK_BYTES } from "./protocol.js";
import { handOverSpills, type SpillDirs } from "./spill.js";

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
      },
      transport,
      dirs,
    );
    const fullCopy = path.join(dirs.outDir, "pi-mcp-00000000000000aa.txt");
    const binCopy = path.join(dirs.outDir, "pi-mcp-00000000000000bb.png");
    expect(result?.content).toEqual([
      text(`Warning: truncated output\n\n[Full output: ${fullCopy} (read it with offset/limit)]`),
      text(`[Binary resource file:///x.png (image/png) saved to ${binCopy}]`),
      image,
    ]);
    expect(result).not.toHaveProperty("structuredContent");
    expect(await readFile(fullCopy, "utf8")).toBe('{"results":[1,2,3]}');
    expect([...(await readFile(binCopy))]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it("moves a file larger than one chunk in chunks, once, even when the path appears twice", async () => {
    const big = Buffer.alloc(CHUNK_BYTES * 2 + 17, "x");
    const file = await spill(NAME, big);
    const result = await handOverSpills(
      { content: [text(`Full output: ${file}`), text(`again ${file}`)] },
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
      { content: [text(`Full output: ${link}`)] },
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
      { content: [text(`Full output: ${file}`)] },
      transport,
      dirs,
    );
    expect((result?.content[1] as { text: string }).text).toMatch(/EEXIST/);
    expect(await readFile(path.join(dirs.outDir, NAME), "utf8")).toBe("planted");
  });
});
