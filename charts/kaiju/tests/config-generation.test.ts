import { describe, expect, it } from "vitest";
import { envOf, find, render, type Manifest } from "./sandbox.test-helpers.js";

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
      | (Manifest & { subjects: { name: string }[] })
      | undefined;
    expect(binding?.subjects.map((s) => s.name).sort()).toEqual([
      "kaiju-scheduler",
      "kaiju-server",
    ]);
  });
});
