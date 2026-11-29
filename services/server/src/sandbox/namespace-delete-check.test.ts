import { describe, expect, it } from "vitest";
import { createFakeKube } from "../testing/fake-kube.js";
import { KubeApiError } from "./kube.js";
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
  });

  it("refuses when the policy pins another prefix", async () => {
    const kube = createFakeKube();
    kube.admissionPrefix = "kobe-team-";
    await expect(checkNamespaceDeleteAdmission(kube, "kaiju-team-", "kaiju")).rejects.toThrow(
      /confines the server to kobe-team-\* namespaces/,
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
