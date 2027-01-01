import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

// Render tests for the upload settings (KOBE-185): chart values -> server env, defaults equal the
// code defaults in services/server/src/uploads/settings.ts.

const CHART_DIR = fileURLToPath(new URL("..", import.meta.url));
const HELM = process.env.HELM_BIN ?? "helm";
const BASE: Record<string, string> = {
  "ingress.host": "kaiju.example.com",
  "postgres.external.existingSecret": "kaiju-db",
  "s3.endpoint": "https://s3.example.com",
  "s3.bucket": "kaiju",
  "s3.existingSecret": "kaiju-s3",
  "smtp.host": "smtp.example.com",
  "smtp.from": "Kaiju <kaiju@example.com>",
  "global.allowGeneratedSecretsOffline": "true",
};

type Manifest = { kind: string; metadata: { name: string }; [k: string]: any };

function helm(values: Record<string, string>): string {
  const args = Object.entries({ ...BASE, ...values }).flatMap(([k, v]) => ["--set", `${k}=${v}`]);
  return execFileSync(HELM, ["template", "kaiju", CHART_DIR, "-n", "kaiju", ...args], {
    encoding: "utf8",
    stdio: "pipe",
  });
}

function serverEnv(values: Record<string, string> = {}): Record<string, string> {
  const ms = parseAllDocuments(helm(values))
    .map((d) => d.toJSON() as Manifest | null)
    .filter((m): m is Manifest => m !== null);
  const dep = ms.find((m) => m.kind === "Deployment" && m.metadata.name === "kaiju-server");
  const env = (dep?.spec.template.spec.containers[0].env ?? []) as {
    name: string;
    value?: string;
  }[];
  return Object.fromEntries(env.map((e) => [e.name, e.value ?? ""]));
}

describe("upload settings", () => {
  it("defaults to the server's code defaults", () => {
    const env = serverEnv();
    expect(env.KAIJU_UPLOAD_MAX_FILE_BYTES).toBe(String(100 * 1024 ** 2));
    expect(env.KAIJU_UPLOAD_MAX_MESSAGE_BYTES).toBe(String(500 * 1024 ** 2));
    expect(env.KAIJU_TEAM_STORAGE_QUOTA_BYTES).toBe(String(50 * 1024 ** 3));
    expect(env.KAIJU_UPLOAD_ORPHAN_HOURS).toBe("24");
    // Workspaces GV2/GV3 (KOBE-579): the object budget and the per-project history cap.
    expect(env.KAIJU_TEAM_MAX_OBJECTS).toBe("2000000");
    expect(env.KAIJU_PROJECT_HISTORY_MAX_COMMITS).toBe("1000");
    // KOBE-1208: what the marked shared folders of a Workspace may hold together.
    expect(env.KAIJU_MARKED_FOLDERS_MAX_BYTES).toBe(String(2 * 1024 ** 3));
  });

  it("passes overrides through as plain integers", () => {
    const env = serverEnv({
      "server.uploads.maxFileBytes": "2097152",
      "server.uploads.maxMessageBytes": "4194304",
      "server.uploads.teamStorageQuotaBytes": "107374182400",
      "server.uploads.orphanHours": "72",
      "server.uploads.teamMaxObjects": "5000",
      "server.uploads.projectHistoryMaxCommits": "50",
      "server.uploads.markedFoldersMaxBytes": "1048576",
    });
    expect(env).toMatchObject({
      KAIJU_UPLOAD_MAX_FILE_BYTES: "2097152",
      KAIJU_UPLOAD_MAX_MESSAGE_BYTES: "4194304",
      KAIJU_TEAM_STORAGE_QUOTA_BYTES: "107374182400",
      KAIJU_UPLOAD_ORPHAN_HOURS: "72",
      KAIJU_TEAM_MAX_OBJECTS: "5000",
      KAIJU_PROJECT_HISTORY_MAX_COMMITS: "50",
      KAIJU_MARKED_FOLDERS_MAX_BYTES: "1048576",
    });
  });

  it("rejects out-of-range values in the schema", () => {
    expect(() => helm({ "server.uploads.orphanHours": "721" })).toThrow();
    expect(() => helm({ "server.uploads.maxFileBytes": "0" })).toThrow();
    expect(() => helm({ "server.uploads.bogus": "1" })).toThrow();
  });
});
