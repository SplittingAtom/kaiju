import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { pinnedToolSchema } from "@kaiju/db";
import { GIT_TOOLS } from "../git-tools/catalog.js";
import { gitPinnedTool } from "../git-tools/pinned.js";
import { KAIJU_DOCS_TOOLS } from "./docs/index.js";
import { kaijuPinnedTool, kaijuPinnedTools } from "./pinned.js";
import { KAIJU_ADMIN_TOOLS } from "./tools/index.js";

/**
 * KOBE-1153: a run start pins the built-in connectors' tools from the code's catalog. Turning each
 * zod schema into JSON Schema took ~15–25 ms per run start; the entries are a pure function of
 * the code and the connector's name, so each is built once per process.
 */
describe("built-in pinned tools are built once (KOBE-1153)", () => {
  it("returns the same entry for the same tool and connector name", () => {
    const tool = KAIJU_ADMIN_TOOLS[0];
    if (tool === undefined) throw new Error("no admin tool");
    const first = kaijuPinnedTool("kaiju", tool);
    expect(kaijuPinnedTool("kaiju", tool)).toBe(first);
    const renamed = kaijuPinnedTool("kaiju-builtin", tool);
    expect(renamed).not.toBe(first);
    expect(renamed.pi_name).toBe(`mcp__kaiju_builtin__${tool.name}`);
    expect(renamed.sha256).toBe(first.sha256);
  });

  it("caches git tools too, though each is wrapped anew per call", () => {
    const tool = GIT_TOOLS[0];
    if (tool === undefined) throw new Error("no git tool");
    expect(gitPinnedTool("git", tool)).toBe(gitPinnedTool("git", tool));
  });

  it("keeps entries valid and immutable", () => {
    const all = kaijuPinnedTools("kaiju");
    expect(all).toHaveLength(KAIJU_DOCS_TOOLS.length + KAIJU_ADMIN_TOOLS.length);
    for (const t of all) {
      expect(pinnedToolSchema.safeParse(t).success).toBe(true);
      expect(Object.isFrozen(t)).toBe(true);
      expect(Object.isFrozen(t.input_schema)).toBe(true);
      const { pi_name: _p, annotations: _a, sha256, status: _s, ...definition } = t;
      // The pin is still the hash of the definition (name, title, description, schemas).
      expect(sha256).toBe(
        createHash("sha256")
          .update(
            JSON.stringify({
              name: definition.name,
              title: definition.title,
              description: definition.description,
              input_schema: definition.input_schema,
              ...(definition.output_schema === undefined
                ? {}
                : { output_schema: definition.output_schema }),
            }),
          )
          .digest("hex"),
      );
    }
  });

  it("is cheap after the first build", () => {
    kaijuPinnedTools("kaiju");
    const started = performance.now();
    for (let i = 0; i < 20; i += 1) kaijuPinnedTools("kaiju");
    expect((performance.now() - started) / 20).toBeLessThan(2);
  });
});
