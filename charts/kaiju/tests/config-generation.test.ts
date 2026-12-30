import { describe, expect, it } from "vitest";
import {
  GUARDED_KINDS,
  WRITE_ONLY_KINDS,
} from "../../../services/server/src/sandbox/config-generation.js";
import { byKind, envOf, find, render, type Manifest } from "./sandbox.test-helpers.js";

/**
 * KOBE-1166: the config generation that keeps a pod of the previous release from putting back a
 * team NetworkPolicy during a rolling upgrade. The server and the scheduler carry the same value
 * (the Helm revision; `helm template` renders revision 1), and the ConfigMap Helm applies before
 * rolling the Deployments holds the current one, readable by both (by name only).
 */

const configOf = (ms: Manifest[], deployment: string) =>
  JSON.parse(envOf(ms, deployment).find((e) => e.name === "KAIJU_SANDBOX_CONFIG")?.value ?? "{}");

describe("config generation (KOBE-1166)", () => {
  const ms = render();

  it("gives the server and the scheduler the same generation: the release revision", () => {
    const server = configOf(ms, "kaiju-server").configGeneration;
    expect(server).toEqual({ value: 1, configMap: "kaiju-config-generation" });
    expect(configOf(ms, "kaiju-scheduler").configGeneration).toEqual(server);
  });

  it("renders the current generation into a plain ConfigMap (not a hook: Helm applies it before the Deployments)", () => {
    const cm = find(ms, "ConfigMap", "kaiju-config-generation");
    expect(cm?.data).toEqual({ generation: "1" });
    expect(cm?.metadata.annotations?.["helm.sh/hook"]).toBeUndefined();
  });

  it("lets the server and the scheduler read that ConfigMap by name only, nothing else", () => {
    const role = find(ms, "Role", "kaiju-sandbox-orchestrator") as
      | (Manifest & { rules: { resources: string[]; verbs: string[]; resourceNames?: string[] }[] })
      | undefined;
    const rules = (role?.rules ?? []).filter((r) => r.resources.includes("configmaps"));
    expect(rules).toEqual([
      {
        apiGroups: [""],
        resources: ["configmaps"],
        verbs: ["get"],
        resourceNames: ["kaiju-config-generation"],
      },
    ]);
    const binding = find(ms, "RoleBinding", "kaiju-sandbox-orchestrator") as
      (Manifest & { subjects: { name: string }[] }) | undefined;
    expect(binding?.subjects.map((s) => s.name).sort()).toEqual([
      "kaiju-scheduler",
      "kaiju-server",
    ]);
  });

  it("grants get on every kind the guard reads before writing, in the role it reads it with", () => {
    type Rule = {
      apiGroups: string[];
      resources: string[];
      verbs: string[];
      resourceNames?: string[];
    };
    const roleRules = (suffix: string): Rule[] =>
      (
        byKind(ms, "ClusterRole").find((r) => r.metadata.name.endsWith(suffix)) as
          (Manifest & { rules: Rule[] }) | undefined
      )?.rules ?? [];
    const roles = {
      manager: roleRules("-sandbox-manager"),
      orchestrator: roleRules("-sandbox-orchestrator"),
    };
    for (const k of GUARDED_KINDS) {
      const grants = roles[k.role].filter(
        (r) =>
          r.apiGroups.includes(k.group) &&
          r.resources.includes(k.resource) &&
          r.verbs.includes("get"),
      );
      expect(grants.length, `${k.role}: get ${k.resource}`).toBeGreaterThan(0);
      // Never cluster-wide beyond what the guard reads: a by-name grant names exactly its object.
      // (the server's RoleBinding in each team namespace, `kaiju-server` under the default prefix).
      if (k.byName)
        expect(
          grants.map((g) => g.resourceNames),
          k.resource,
        ).toEqual([["kaiju-server"]]);
    }
  });

  it("never grants a read of the write-only kinds (no Secret reads)", () => {
    expect(WRITE_ONLY_KINDS).toEqual(["Secret"]);
    for (const role of byKind(ms, "ClusterRole")) {
      for (const r of (role as Manifest & { rules?: { resources: string[]; verbs: string[] }[] })
        .rules ?? []) {
        if (r.resources.includes("secrets") && role.metadata.name.includes("sandbox")) {
          expect(r.verbs, role.metadata.name).not.toContain("get");
          expect(r.verbs, role.metadata.name).not.toContain("list");
        }
      }
    }
  });
});
