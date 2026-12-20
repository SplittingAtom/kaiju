"use client";

import type { RefObject } from "react";
import type { AgentDetail, AgentEval } from "../../../../lib/admin/api/team/agent-builder";
import type { validateForm } from "../../../../lib/admin/agent-builder/form-model";
import { PublishDialog } from "./publish-dialog";
import { leftOutText } from "./skill-updates";

type PublishResult = Parameters<NonNullable<Parameters<typeof PublishDialog>[0]["onPublished"]>>[0];

/**
 * The Publish… dialog (D19): what goes out, then either a published version or, behind the team's
 * Orbit gate (KOBE-93), an evaluation the page follows in its Test section.
 */
export function PublishFlow({
  teamId,
  agent,
  validation,
  publishing,
  publishButton,
  onPublishingChange,
  onEvalStarted,
  onPublished,
}: {
  readonly teamId: string;
  readonly agent: AgentDetail;
  readonly validation: ReturnType<typeof validateForm>;
  readonly publishing: boolean;
  readonly publishButton: RefObject<HTMLButtonElement | null>;
  readonly onPublishingChange: (publishing: boolean) => void;
  readonly onEvalStarted: (started: AgentEval) => void;
  /** A publish landed: the server's agent, the version and the "Published" notice text. */
  readonly onPublished: (result: PublishResult, notice: string) => void;
}) {
  if (!publishing || !validation.ok) return null;
  return (
    <PublishDialog
      teamId={teamId}
      agent={agent}
      warnings={validation.warnings}
      // The Publish button, or, while an evaluation it started runs (the button is disabled),
      // the evaluation's heading.
      returnFocus={() =>
        publishButton.current?.disabled === false
          ? publishButton.current
          : document.getElementById("eval-heading")
      }
      onClose={() => onPublishingChange(false)}
      onEvaluating={(started) => {
        onEvalStarted(started);
        onPublishingChange(false);
      }}
      onPublished={(result, version) => {
        // KOBE-318: named team skills with no loadable version are left out of the version.
        const leftOut = (result.skillsLeftOut ?? []).map((s) => leftOutText(s, version));
        onPublished(result, [`Published v${version}.`, ...leftOut].join(" "));
        onPublishingChange(false);
      }}
    />
  );
}
