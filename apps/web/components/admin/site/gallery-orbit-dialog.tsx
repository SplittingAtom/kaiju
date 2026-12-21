"use client";

import { useState } from "react";
import { AGENT_ORBIT_OVERRIDE_REASON_MAX } from "@kaiju/protocol";
import type { ApiError } from "../../../lib/api/client";
import { getGalleryOrbitEstimate, listMyTeamsForEval } from "../../../lib/admin/api/site/gallery";
import { orbitEstimateText } from "../../../lib/agents/orbit-api";
import type { OrbitBelow } from "../../../lib/admin/api/team/agent-publish";
import { Button, Dialog, DialogClose, Field, Select, Textarea } from "../../ui/console";
import { ErrorNotice } from "../error-notice";
import { ResourceView } from "../parts";
import { useResource } from "../use-resource";
import { FailingCases } from "../team/agent-builder/publish-plan-view";

/**
 * A gallery version reaches every Workspace, so it needs a passing Orbit run before it is
 * published (KOBE-1033, Agent builder 5.9). Gallery agents belong to no Workspace: the Site admin
 * picks one they belong to to run Orbit in, or publishes anyway with a reason (audited). Shown
 * when Publish was refused for want of a run, or below the minimum (with the failing cases).
 */
export function GalleryOrbitDialog({
  agentId,
  name,
  refusal,
  pending,
  error,
  returnFocus,
  onClose,
  onRun,
  onOverride,
}: {
  /** Reads the estimate of a run in the chosen Workspace (KOBE-1038, AB-20). */
  readonly agentId: string;
  readonly name: string;
  readonly refusal: ApiError;
  readonly pending: boolean;
  readonly error: ApiError | null;
  readonly returnFocus: () => HTMLElement | null;
  readonly onClose: () => void;
  readonly onRun: (teamId: string) => Promise<void>;
  readonly onOverride: (reason: string) => Promise<void>;
}) {
  const { state } = useResource(listMyTeamsForEval);
  const [choice, setChoice] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const below =
    refusal.code === "orbit_below_minimum"
      ? (refusal.details as OrbitBelow | undefined)
      : undefined;
  const text = reason.trim();
  const reasonProblem =
    text.length === 0
      ? "Say why this version may go out without a passing run."
      : text.length > AGENT_ORBIT_OVERRIDE_REASON_MAX
        ? `At most ${AGENT_ORBIT_OVERRIDE_REASON_MAX} characters.`
        : undefined;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
      title={`Orbit safety check for ${name}`}
      description={refusal.message}
      returnFocus={returnFocus}
    >
      {below?.failures && <FailingCases below={below} />}
      {error && <ErrorNotice error={error} />}
      {refusal.code !== "orbit_unavailable" && (
        <ResourceView state={state} label="your Workspaces">
          {({ teams }) => {
            const teamId = choice ?? teams[0]?.id ?? "";
            return (
              <form
                aria-label="Run Orbit"
                className="flex flex-col gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (teamId) void onRun(teamId);
                }}
              >
                <Field
                  label="Run Orbit in"
                  hint="A Workspace you belong to: its sandbox runtime and model budget."
                >
                  <Select value={teamId} onChange={(e) => setChoice(e.target.value)}>
                    {teams.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                {teamId && <GalleryEstimate key={teamId} agentId={agentId} teamId={teamId} />}
                <div className="flex justify-end">
                  <Button type="submit" variant="primary" loading={pending} disabled={!teamId}>
                    {below ? "Run Orbit again and publish" : "Run Orbit and publish"}
                  </Button>
                </div>
              </form>
            );
          }}
        </ResourceView>
      )}
      <form
        aria-label="Publish anyway"
        className="mt-4 flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (reasonProblem === undefined) void onOverride(text);
        }}
      >
        <Field
          label="Or publish anyway: reason"
          hint="Recorded in the audit log with your name. This applies to this version only."
          error={reason.length > 0 ? reasonProblem : undefined}
        >
          <Textarea
            rows={2}
            value={reason}
            maxLength={AGENT_ORBIT_OVERRIDE_REASON_MAX}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
        <div className="flex flex-wrap justify-end gap-2">
          <DialogClose asChild>
            <Button type="button" disabled={pending}>
              Cancel
            </Button>
          </DialogClose>
          <Button
            type="submit"
            variant="danger"
            loading={pending}
            disabled={reasonProblem !== undefined}
          >
            Publish anyway
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** The cost of a run in the chosen Workspace, charged to the Site admin's budget there. */
function GalleryEstimate({
  agentId,
  teamId,
}: {
  readonly agentId: string;
  readonly teamId: string;
}) {
  const { state } = useResource(() => getGalleryOrbitEstimate(agentId, teamId));
  if (state.status !== "ready" || state.data === null) return null;
  return (
    <p className="m-0 text-sm text-console-muted">
      {`The run costs ${orbitEstimateText(state.data)}, charged to your model budget in that Workspace.`}
    </p>
  );
}
