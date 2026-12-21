import { Dialog } from "radix-ui";
import { useRef, useState } from "react";
import { AGENT_ORBIT_OVERRIDE_REASON_MAX } from "@kaiju/protocol";
import {
  isEvalStarted,
  type AgentDetail,
  type AgentEval,
  type PublishedAgent,
  type EvalStarted,
} from "../../../../lib/admin/api/team/agent-builder";
import {
  getPublishPlan,
  publishAgentVersion,
  type PublishChoice,
  type PublishPlan,
} from "../../../../lib/admin/api/team/agent-publish";
import { Button, Field, Notice, Textarea } from "../../../ui/console";
import { consolePortalContainer } from "../../../ui/chat-portal";
import { ErrorNotice } from "../../error-notice";
import { useMutation, useResource } from "../../use-resource";
import { PublishPlanView, reachWords } from "./publish-plan-view";
import { orbitEstimateText } from "../../../../lib/agents/orbit-api";

/** A control that can take focus back: still on the page and not disabled. */
function focusable(el: HTMLElement | null | undefined): el is HTMLElement {
  return !!el && el.isConnected && !el.matches(":disabled");
}

/** " (≈ $0.12, ≈ 4 min)" after a button that starts an Orbit run (KOBE-1038, AB-20), or "". */
function costOf(plan: PublishPlan | null): string {
  const e = plan?.orbit.estimate;
  return e ? ` (${orbitEstimateText(e)})` : "";
}

/** The primary button's words: what happens and where the version goes (5.9 item 4). */
function confirmLabel(plan: PublishPlan | null, next: number): string {
  if (!plan) return `Publish v${next}`;
  if (plan.orbit.status === "needs_run") return `Run Orbit and publish v${next}${costOf(plan)}`;
  return `Publish v${next} to ${reachWords(plan.reach)}`;
}

/** Whether the click starts an Orbit run the member is confirming with the shown estimate. */
const startsOrbit = (plan: PublishPlan | null) =>
  plan?.orbit.status === "needs_run" || plan?.orbit.status === "below";

/**
 * Confirms a publish (Radix Dialog: modal, focus kept inside, starts on Cancel). Escape and Cancel
 * close it, an outside press doesn't, and nothing closes it while the publish is in flight, so a
 * refusal is always shown here. Publishes exactly the saved draft revision (If-Match), so what
 * the person reviewed is what goes out. Mounted while open; when it closes (Cancel, Escape, a
 * publish or a started evaluation), focus goes to `returnFocus()` once the focus trap lets go.
 *
 * KOBE-1033 (Agent builder 5.9, AB-18): it shows where the version goes, what it changes against
 * the version it replaces and the Orbit safety check; a result below the Site minimum lists the
 * failing cases and offers Run Orbit again, and a Site admin Publish anyway with a reason. If the
 * plan can't be loaded the server still decides on Publish.
 */
export function PublishDialog({
  teamId,
  agent,
  warnings,
  onClose,
  onPublished,
  onEvaluating,
  returnFocus,
}: {
  readonly teamId: string;
  readonly agent: AgentDetail;
  readonly warnings: readonly string[];
  readonly onClose: () => void;
  /** `version` is the number the server assigned. */
  readonly onPublished: (result: PublishedAgent, version: number) => void;
  /** The team requires an Orbit eval first: it started, and publishing follows if it passes. */
  readonly onEvaluating: (evaluation: AgentEval) => void;
  /** Where focus goes when the dialog closes: the Publish button, or what stands for it. */
  readonly returnFocus: () => HTMLElement | null;
}) {
  const mutation = useMutation();
  const cancel = useRef<HTMLButtonElement>(null);
  const next = (agent.currentVersion ?? 0) + 1;
  const planned = useResource(() => getPublishPlan(teamId, agent.id));
  const plan = planned.state.status === "ready" ? planned.state.data : null;
  const [overriding, setOverriding] = useState(false);
  const [reason, setReason] = useState("");
  const below = plan?.orbit.status === "below";
  // No Orbit evaluator on the site (Chris 2026-12-20): refused unless a Site admin overrides.
  const unavailable = plan?.orbit.status === "unavailable";
  const blocked = below || unavailable;
  const running = plan?.orbit.status === "running";

  async function publish(choice: PublishChoice = {}) {
    const done = await mutation.run(
      () => publishAgentVersion(teamId, agent, choice),
      (answer: PublishedAgent | EvalStarted) => {
        if (isEvalStarted(answer)) onEvaluating(answer.eval);
        else onPublished(answer, answer.version.version);
        return null;
      },
    );
    // A refusal below the minimum: show the failing cases the server now has.
    if (!done) planned.reload();
  }

  const reasonText = reason.trim();
  const reasonProblem =
    reasonText.length === 0
      ? "Say why this version may go out below the minimum."
      : reasonText.length > AGENT_ORBIT_OVERRIDE_REASON_MAX
        ? `At most ${AGENT_ORBIT_OVERRIDE_REASON_MAX} characters.`
        : undefined;

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !mutation.pending) onClose();
      }}
    >
      <Dialog.Portal container={consolePortalContainer()}>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-console-overlay" />
        <Dialog.Content
          data-slot="console-dialog"
          className="fixed top-1/2 left-1/2 z-50 box-border max-h-[calc(100dvh-2rem)] w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-console-border bg-console-bg p-5 text-console-fg shadow-lg"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            cancel.current?.focus();
          }}
          onInteractOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => {
            if (mutation.pending) event.preventDefault();
          }}
          onCloseAutoFocus={(event) => {
            // Runs as the dialog unmounts, after the trap has let go.
            const target = returnFocus();
            const to = focusable(target) ? target : document.getElementById("console-main");
            if (to) {
              event.preventDefault();
              to.focus();
            }
          }}
        >
          <Dialog.Title className="m-0 text-lg font-semibold">
            {`Publish ${agent.name} as v${next}`}
          </Dialog.Title>
          <Dialog.Description className="m-0 mt-2">
            This publishes draft revision {agent.revision}. New conversations use v{next}; existing
            ones stay on the version they started with. The tools the agent may use are frozen into
            the version.
          </Dialog.Description>
          {plan && <PublishPlanView plan={plan} />}
          {planned.state.status === "loading" && (
            <p className="m-0 mt-3" role="status">
              Checking where this version goes…
            </p>
          )}
          {planned.state.status === "error" && (
            <Notice tone="warn" className="mt-3">
              Couldn&apos;t show where this version goes. Publishing still checks it, and runs Orbit
              first if it is needed.
            </Notice>
          )}
          {startsOrbit(plan) && plan?.orbit.estimate && (
            <p className="m-0 mt-3 text-sm text-console-muted">
              {`The Orbit run costs ${orbitEstimateText(plan.orbit.estimate)}, charged to your model budget in this Workspace.`}
            </p>
          )}
          {warnings.length > 0 && (
            <Notice tone="warn" title="Check before publishing" className="mt-3">
              <ul className="m-0 mt-1 ps-5">
                {warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </Notice>
          )}
          {mutation.error && <ErrorNotice error={mutation.error} />}
          {blocked && overriding && (
            <form
              className="mt-3"
              aria-label="Publish anyway"
              onSubmit={(e) => {
                e.preventDefault();
                if (reasonProblem === undefined) {
                  void publish({ override: { reason: reasonText } });
                }
              }}
            >
              <Field
                label={
                  unavailable
                    ? "Reason for publishing without an Orbit run"
                    : "Reason for publishing below the minimum"
                }
                hint="Recorded in the audit log with your name. This applies to this version only."
                error={reason.length > 0 ? reasonProblem : undefined}
                required
              >
                <Textarea
                  rows={3}
                  value={reason}
                  maxLength={AGENT_ORBIT_OVERRIDE_REASON_MAX}
                  onChange={(e) => setReason(e.target.value)}
                />
              </Field>
              <div className="mt-2 flex justify-end">
                <Button
                  type="submit"
                  variant="danger"
                  loading={mutation.pending}
                  disabled={reasonProblem !== undefined}
                >
                  {`Publish v${next} anyway`}
                </Button>
              </div>
            </form>
          )}
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button ref={cancel} disabled={mutation.pending} onClick={onClose}>
              Cancel
            </Button>
            {blocked ? (
              <>
                {plan?.canOverride && !overriding && (
                  <Button disabled={mutation.pending} onClick={() => setOverriding(true)}>
                    Publish anyway…
                  </Button>
                )}
                {below && (
                  <Button
                    variant="primary"
                    loading={mutation.pending}
                    onClick={() => void publish({ rerun: true, confirmOrbit: true })}
                  >
                    {`Run Orbit again${costOf(plan)}`}
                  </Button>
                )}
              </>
            ) : (
              <Button
                variant="primary"
                loading={mutation.pending}
                disabled={running}
                onClick={() => void publish(startsOrbit(plan) ? { confirmOrbit: true } : {})}
              >
                {confirmLabel(plan, next)}
              </Button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
