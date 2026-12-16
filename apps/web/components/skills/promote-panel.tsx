"use client";

import {
  previewPromotion,
  promoteVersion,
  type PromoteSource,
} from "../../lib/skills/promotions-api";
import type { EventSourceFactory } from "../../lib/chat/stream";
import { MutationStatus } from "../admin/error-notice";
import { ResourceView } from "../admin/parts";
import { useMutation, useResource } from "../admin/use-resource";
import { Button } from "../ui/console";
import { CreateManifest } from "./create-manifest";
import { VersionEvalRun } from "./version-eval-run";
import { Refusals, WhatLeaves } from "./what-leaves";

/** Refusals a run of this version's evals answers (KOBE-991). */
const NEEDS_EVALS = new Set(["no_scorecard", "stale"]);

/**
 * Promote to Site for one version (KOBE-333, SK19): what leaves the team, the Site's rules with
 * their reasons, then Promote. A Builder's promotion of a team skill may wait for a Team admin.
 * Without a scorecard of this package it offers Run evals of this version, then checks again
 * (KOBE-991).
 */
export function PromotePanel({
  teamId,
  source,
  onDone,
  eventSource,
}: {
  readonly teamId: string;
  readonly source: PromoteSource;
  readonly onDone: () => void;
  /** Tests inject the eval event stream. */
  readonly eventSource?: EventSourceFactory;
}) {
  const { state, reload } = useResource(() => previewPromotion(teamId, source));
  const mutation = useMutation();
  const promote = () =>
    mutation.run(
      () => promoteVersion(teamId, source),
      (r) =>
        r.state === "submitted"
          ? "Submitted to the Site Registry for review."
          : "Sent to your Team admins: they confirm before it leaves the team.",
    );
  return (
    <div className="flex flex-col gap-2" role="group" aria-label="Promote to Site">
      <ResourceView state={state} label="what would leave the team">
        {(preview) => (
          <>
            <WhatLeaves preview={preview} />
            <Refusals preview={preview} />
            {preview.refusals.some((r) => r.code === "no_manifest") && (
              <CreateManifest teamId={teamId} source={source} />
            )}
            {preview.refusals.some((r) => NEEDS_EVALS.has(r.code)) && (
              <VersionEvalRun
                teamId={teamId}
                version={{ scope: source.scope, skillId: source.skillId, seq: source.version }}
                onFinished={reload}
                eventSource={eventSource}
              />
            )}
            <div>
              <Button
                variant="primary"
                size="sm"
                disabled={
                  mutation.pending || preview.refusals.length > 0 || mutation.notice !== null
                }
                onClick={() => void promote()}
              >
                Promote
              </Button>{" "}
              <Button variant="ghost" size="sm" onClick={onDone}>
                Close
              </Button>
            </div>
          </>
        )}
      </ResourceView>
      <MutationStatus error={mutation.error} notice={mutation.notice} />
    </div>
  );
}
