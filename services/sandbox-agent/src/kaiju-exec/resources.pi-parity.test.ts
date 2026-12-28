import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { limitText, type OutputFiles } from "./resources.js";

/**
 * resources.ts copies pi-mcp's output limit (pi-mcp is not importable from an extension): the cut
 * of a capped listing must stay what the pinned Pi itself produces, so the model and the chat's
 * tool card read it the same way after a Pi upgrade. Skipped when Pi is not installed.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PI_MCP = path.resolve(
  HERE,
  "../../../../images/sandbox/pi/node_modules/@earendil-works/pi-mcp/dist/output-limit.js",
);

interface PiLimit {
  MCP_OUTPUT_MAX_BYTES: number;
  limitMcpContent(
    content: { type: string; text?: string }[],
    save?: (data: string, extension: string) => Promise<string>,
  ): Promise<{ content: { type: string; text?: string }[]; fullOutputPath?: string }>;
}

const files: OutputFiles = {
  save: async () => "/pi-tmp/pi-mcp-0000000000000000.txt",
  remove: async () => undefined,
};

describe.skipIf(!existsSync(PI_MCP))(
  "resources.ts matches the pinned pi-mcp's output limit",
  () => {
    it.each([
      ["short", "{}"],
      [
        "long ASCII",
        JSON.stringify({
          resources: Array.from({ length: 2000 }, (_, i) => ({ uri: `x://${i}` })),
        }),
      ],
      ["long multi-byte", "é😀\n".repeat(9000)],
    ])("%s text", async (_name, text) => {
      const pi = (await import(pathToFileURL(PI_MCP).href)) as PiLimit;
      expect(pi.MCP_OUTPUT_MAX_BYTES).toBe(20 * 1024);
      const theirs = await pi.limitMcpContent([{ type: "text", text }], files.save);
      const ours = await limitText(text, files);
      expect(ours.content).toEqual(theirs.content);
      expect(ours.fullOutputPath).toEqual(theirs.fullOutputPath);
    });
  },
);
