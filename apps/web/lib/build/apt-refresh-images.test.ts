import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * KOBE-872: the Debian `apt-get upgrade` layer of every image built with the GitHub Actions layer
 * cache must rebuild at least daily. Its RUN text and base digest never change, so without a
 * changing build arg BuildKit reused the cached layer from before Debian's fixes shipped and
 * publish's Trivy gate failed on fixed CVEs. The arg sits right before that RUN, so the layers
 * above it (the build stage, pnpm fetch) stay cached.
 */
const repoPath = (path: string) => fileURLToPath(new URL(`../../../../${path}`, import.meta.url));
const read = (path: string) => readFileSync(repoPath(path), "utf8");

const ARG = "KAIJU_APT_REFRESH";

/** The final (runtime) stage of a multi-stage Dockerfile. */
function runtimeStage(dockerfile: string): string {
  const stages = dockerfile.split(/^FROM /m);
  return stages[stages.length - 1] ?? "";
}

describe.each([
  "services/Dockerfile",
  "apps/web/Dockerfile",
  "images/sandbox/Dockerfile",
  "images/orbit-eval/Dockerfile",
])("%s", (path) => {
  const runtime = runtimeStage(read(path));

  it(`declares ${ARG} immediately before the runtime stage's apt-get upgrade`, () => {
    const lines = runtime.split("\n").filter((line) => line.trim() !== "" && !line.startsWith("#"));
    const at = lines.findIndex((line) => line.startsWith(`ARG ${ARG}`));
    expect(at).toBeGreaterThan(-1);
    expect(lines[at + 1]).toMatch(/^RUN apt-get update/);
    expect(runtime).toMatch(/apt-get upgrade -y/);
  });

  it(`declares ${ARG} once, in the runtime stage only`, () => {
    expect(read(path).match(new RegExp(`^ARG ${ARG}\\b`, "gm"))).toHaveLength(1);
  });
});

describe.each(["apps/web/Dockerfile", "services/Dockerfile"])("%s base image", (path) => {
  it("pins a node:24-slim digest newer than the one of KOBE-691", () => {
    const pin = read(path).match(/^ARG NODE_IMAGE=node:24-slim@sha256:([0-9a-f]{64})$/m);
    expect(pin?.[1]).toBeDefined();
    expect(pin?.[1]).not.toBe("dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54");
  });
});

describe("workflows", () => {
  const passes = `${ARG}=\${{ steps.apt-refresh.outputs.date }}`;

  it("publish.yml passes the run's date to the scan build and the push build", () => {
    const workflow = read(".github/workflows/publish.yml");
    expect(workflow).toContain("run: scripts/apt-refresh-date.sh");
    expect(workflow.split(passes)).toHaveLength(3);
  });

  it("e2e.yml passes it too, so its builds read publish's cached layer of the day", () => {
    const workflow = read(".github/workflows/e2e.yml");
    expect(workflow).toContain("run: scripts/apt-refresh-date.sh");
    expect(workflow).toContain(passes);
  });
});

describe("scripts/apt-refresh-date.sh", () => {
  /** Runs the script with only PATH (and NODE_ENV) and `env` set; returns what it wrote to GITHUB_OUTPUT. */
  const run = (env: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), "kaiju-apt-refresh-"));
    const output = join(dir, "output");
    try {
      execFileSync(repoPath("scripts/apt-refresh-date.sh"), {
        // NODE_ENV only because Next's ProcessEnv type requires it.
        env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", GITHUB_OUTPUT: output, ...env },
      });
      return readFileSync(output, "utf8");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("writes today's UTC date as a step output outside a workflow run", () => {
    const out = run({});
    expect(out).toBe(`date=${new Date().toISOString().slice(0, 10)}\n`);
  });

  it("uses the run's creation date when given one, so a re-run builds the same arg", () => {
    const out = run({ KAIJU_RUN_CREATED_AT: "2026-11-26T23:59:59Z" });
    expect(out).toBe("date=2026-11-26\n");
  });
});
