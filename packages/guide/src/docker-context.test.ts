// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * KOBE-1000 fix: the images build @kaiju/guide from the Docker context, so both inputs of its
 * build must be in it. On gate1 build 121126-3 docs/release-notes was left out by .dockerignore,
 * the web bundle carried no notes and the What's new dialog never opened.
 */
const dockerignore = readFileSync(
  fileURLToPath(new URL("../../../.dockerignore", import.meta.url)),
  "utf8",
)
  .split("\n")
  .map((l) => l.trim());

describe(".dockerignore", () => {
  it.each(["docs/guide", "docs/release-notes"])("keeps %s in the build context", (dir) => {
    expect(dockerignore).toContain(`!${dir}`);
    expect(dockerignore).toContain(`!${dir}/**`);
  });
});
