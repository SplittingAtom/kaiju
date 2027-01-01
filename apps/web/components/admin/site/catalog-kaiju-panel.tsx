"use client";

import { useState } from "react";
import {
  compareWithKaiju,
  resetToKaiju,
  type KaijuCompare,
  type KaijuState,
} from "../../../lib/admin/api/site/catalog-edit";
import { Badge, Button, Notice, eventTrigger, useConfirm } from "../../ui/console";
import { ErrorNotice } from "../error-notice";
import { useMutation } from "../use-resource";
import { ReviewDiff } from "./skill-review-diff";

/**
 * A detached Kaiju skill (KOBE-495): a Site admin's edit stopped the Kaiju seed publishing it. When
 * Kaiju ships a version above the one it was detached from, the console says so; Compare shows the
 * shipped files against the skill's newest version, and Reset to Kaiju (asks first) re-attaches it
 * when the shipped version is above every Site version (the server says why when it isn't).
 */
export function DetachedBadge({ kaiju }: { readonly kaiju: KaijuState | null }) {
  if (!kaiju?.detached) return null;
  return (
    <Badge tone="accent" title="Edited by a Site admin: Kaiju releases no longer update it">
      Detached
    </Badge>
  );
}

export function KaijuPanel({
  skillId,
  name,
  kaiju,
  onReset,
}: {
  readonly skillId: string;
  readonly name: string;
  readonly kaiju: KaijuState | null;
  readonly onReset: () => void;
}) {
  const [comparison, setComparison] = useState<KaijuCompare | null>(null);
  const mutation = useMutation();
  const [confirm, confirmDialog] = useConfirm();
  if (!kaiju?.detached) return null;

  async function compare(): Promise<void> {
    if (comparison) {
      setComparison(null);
      return;
    }
    await mutation.run(async () => {
      const res = await compareWithKaiju(skillId);
      if (res.ok) setComparison(res.data);
      return res;
    });
  }

  async function reset(trigger: HTMLElement | null): Promise<void> {
    const yes = await confirm(
      {
        title: `Reset ${name} to Kaiju?`,
        description:
          "Kaiju publishes its shipped version as the newest one and releases update the skill again. The Site's versions stay in the catalog; a site draft is discarded.",
        confirmLabel: "Reset to Kaiju",
      },
      trigger,
    );
    if (!yes) return;
    const done = await mutation.run(
      () => resetToKaiju(skillId, comparison?.shipped.packageHash),
      (r) => `Reset to Kaiju: ${name} follows Kaiju's ${r.shippedSemver} again.`,
    );
    if (done) onReset();
  }

  return (
    <Notice tone="info">
      <p className="m-0">
        {kaiju.updateAvailable
          ? `A newer Kaiju version of ${name} is available (${kaiju.shippedVersion ?? ""}; it was detached from ${kaiju.detachedFromVersion ?? ""}).`
          : `${name} is detached from Kaiju (since ${kaiju.detachedFromVersion ?? "its first edit"}): Kaiju releases no longer update it.`}
      </p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <Button size="sm" disabled={mutation.pending} onClick={() => void compare()}>
          {comparison ? "Hide comparison" : "Compare"}
          <span className="sr-only"> {name} with Kaiju&apos;s shipped version</span>
        </Button>
        <Button size="sm" disabled={mutation.pending} onClick={(e) => void reset(eventTrigger(e))}>
          Reset to Kaiju<span className="sr-only"> ({name})</span>
        </Button>
      </div>
      {mutation.error && <ErrorNotice error={mutation.error} />}
      {mutation.notice && <p role="status">{mutation.notice}</p>}
      {comparison && (
        <div className="mt-3">
          <p className="m-0 mb-2 text-sm">
            Kaiju ships {comparison.shipped.semver}; the newest version is{" "}
            {comparison.current.semver} ({comparison.current.publisher}). Added lines are
            Kaiju&apos;s.
          </p>
          <ReviewDiff
            diff={{
              ...comparison.diff,
              against: { id: comparison.current.id, semver: comparison.current.semver },
            }}
          />
        </div>
      )}
      {confirmDialog}
    </Notice>
  );
}
