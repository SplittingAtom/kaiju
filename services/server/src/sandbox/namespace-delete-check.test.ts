import { describe, expect, it } from "vitest";
import { createFakeKube } from "../testing/fake-kube.js";
import { KubeApiError } from "./kube.js";
import { LABEL_TEAM_ID, LABEL_TEAM_NAMESPACE, TEAM_NAMESPACE_PREFIXES } from "./constants.js";
import { checkNamespaceDeleteAdmission } from "./namespace-delete-check.js";

/** KOBE-795: the dry-run delete that proves the admission policy confines namespace deletes. */
describe("checkNamespaceDeleteAdmission", () => {
  it("is confined when the policy refuses the dry run naming the same prefix; nothing is deleted", async () => {
    const kube = createFakeKube();
    kube.seed({ apiVersion: "v1", kind: "Namespace", metadata: { name: "kaiju" } });
    await expect(checkNamespaceDeleteAdmission(kube, "kaiju-team-", "kaiju")).resolves.toBe(
      "confined",
    );
    expect(kube.dryRunDeletes).toEqual([{ apiVersion: "v1", kind: "Namespace", name: "kaiju" }]);
    expect(kube.all("Namespace")).toHaveLength(1);
    // Only dry runs: never a real delete.
    expect(kube.calls.filter((c) => c.verb === "delete")).toEqual([]);
  });

  // Review M3: the label rule, against an unlabelled namespace under the prefix when one exists.
  it("also dry-runs a delete of an unlabelled namespace under the prefix, which the label rule must refuse", async () => {
    const kube = createFakeKube();
    kube.seed({ apiVersion: "v1", kind: "Namespace", metadata: { name: "kaiju-team-handmade" } });
    kube.seed({
      apiVersion: "v1",
      kind: "Namespace",
      metadata: {
        name: "kaiju-team-real",
        labels: { [LABEL_TEAM_NAMESPACE]: "true", [LABEL_TEAM_ID]: "t" },
      },
    });
    await expect(checkNamespaceDeleteAdmission(kube, "kaiju-team-", "kaiju")).resolves.toBe(
      "confined",
    );
    expect(kube.dryRunDeletes.map((r) => r.name)).toEqual(["kaiju", "kaiju-team-handmade"]);
    expect(kube.calls.filter((c) => c.verb === "delete")).toEqual([]);
    expect(kube.all("Namespace")).toHaveLength(2);
  });

  it("never picks an unlabelled namespace that is already Terminating as the probe", async () => {
    const kube = createFakeKube();
    kube.seed({
      apiVersion: "v1",
      kind: "Namespace",
      metadata: { name: "kaiju-team-going", deletionTimestamp: "2026-11-29T10:00:00Z" },
    });
    // A dry-run delete of it would fail the check; it must not be tried.
    kube.deleteDryRun = (ref) => {
      if (ref.name === "kaiju-team-going") throw new KubeApiError(409, "namespace is terminating");
      throw new KubeApiError(403, "denied: Kaiju may only manage kaiju-team-* namespaces");
    };
    await expect(checkNamespaceDeleteAdmission(kube, "kaiju-team-", "kaiju")).resolves.toBe(
      "confined",
    );
    expect(kube.dryRunDeletes.map((r) => r.name)).toEqual(["kaiju"]);
  });

  it("refuses when the policy lets an unlabelled namespace under the prefix be deleted", async () => {
    const kube = createFakeKube();
    kube.seed({ apiVersion: "v1", kind: "Namespace", metadata: { name: "kaiju-team-handmade" } });
    kube.deleteDryRun = (ref) => {
      if (!ref.name.startsWith("kaiju-team-")) {
        throw new KubeApiError(403, "denied: Kaiju may only manage kaiju-team-* namespaces");
      }
    };
    await expect(checkNamespaceDeleteAdmission(kube, "kaiju-team-", "kaiju")).rejects.toThrow(
      /not labelled as a team namespace/,
    );
    expect(kube.all("Namespace")).toHaveLength(1);
  });

  it("refuses when the policy pins another prefix", async () => {
    const kube = createFakeKube();
    // The pre-rename prefix (TEAM_NAMESPACE_PREFIXES[1]).
    const kept = TEAM_NAMESPACE_PREFIXES[1];
    kube.admissionPrefix = kept;
    await expect(checkNamespaceDeleteAdmission(kube, "kaiju-team-", "kaiju")).rejects.toThrow(
      `confines the server to ${kept}* namespaces`,
    );
  });

  it("refuses when the dry run is allowed (no policy)", async () => {
    const kube = createFakeKube();
    kube.deleteDryRun = () => undefined;
    await expect(checkNamespaceDeleteAdmission(kube, "kaiju-team-", "kaiju")).rejects.toThrow(
      /does not confine namespace deletes/,
    );
  });

  it("reports not_permitted when RBAC grants no delete, and passes other errors on", async () => {
    const kube = createFakeKube();
    kube.deleteDryRun = () => {
      throw new KubeApiError(403, 'User "x" cannot delete resource "namespaces" in API group ""');
    };
    await expect(checkNamespaceDeleteAdmission(kube, "kaiju-team-", "kaiju")).resolves.toBe(
      "not_permitted",
    );
    kube.deleteDryRun = () => {
      throw new KubeApiError(500, "etcd unavailable");
    };
    await expect(checkNamespaceDeleteAdmission(kube, "kaiju-team-", "kaiju")).rejects.toThrow(
      /etcd/,
    );
  });
});
