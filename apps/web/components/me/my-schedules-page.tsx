"use client";

import { PauseIcon, PencilIcon, PlayIcon, Trash2Icon } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef } from "react";
import { MAX_ACTIVE_SCHEDULES_PER_USER } from "@kaiju/protocol";
import {
  createSchedulesApi,
  type Schedule,
  type ScheduleAgent,
  type ScheduleDraft,
} from "../../lib/schedules/api";
import { describeRecurrence, formatInZone } from "../../lib/schedules/format";
import { pausedByLabel } from "../../lib/schedules/paused-by";
import { useTeamAccess } from "../admin/console-context";
import { PageMutationStatus } from "../admin/error-notice";
import { ResourceView } from "../admin/parts";
import { useFocusAfterRemoval } from "../admin/use-focus-after-removal";
import { useMutation, useResource } from "../admin/use-resource";
import {
  Badge,
  Button,
  EntityPanel,
  IconButton,
  ListEmpty,
  ListSection,
  PageHeader,
  RowActions,
  RowName,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  eventTrigger,
  useConfirm,
  useEntityPanel,
} from "../ui/console";
import { ScheduleForm } from "./schedule-form";

/** The list's heading: focus lands here when a delete empties the list. */
const HEADING = "your-schedules";

function statusOf(s: Schedule): string {
  if (s.active) return "Active";
  return s.pausedBy === null ? "Paused" : pausedByLabel(s.pausedBy);
}

/** Names a schedule in its buttons and its panel: the prompt's start. */
const labelOf = (s: Schedule) => s.prompt.replace(/\s+/g, " ").trim().slice(0, 80);

function StatusBadge({ schedule: s }: { readonly schedule: Schedule }) {
  return (
    <Badge tone={s.active ? "running" : s.pausedBy === null ? "neutral" : "attention"}>
      {statusOf(s)}
    </Badge>
  );
}

function Row({
  schedule: s,
  agentName,
  busy,
  onDetails,
  onEdit,
  onToggle,
  onDelete,
}: {
  readonly schedule: Schedule;
  readonly agentName: string;
  readonly busy: boolean;
  readonly onDetails: (opener: HTMLElement) => void;
  readonly onEdit: (opener: HTMLElement) => void;
  readonly onToggle: () => void;
  readonly onDelete: (trigger: HTMLElement | null) => void;
}) {
  const label = labelOf(s);
  const adminPaused = !s.active && s.pausedBy === "team_admin";
  return (
    <TableRow>
      <TableRowHeader className="font-normal break-words">
        <RowName className="font-normal" onClick={(e) => onDetails(e.currentTarget)}>
          {s.prompt}
        </RowName>
      </TableRowHeader>
      <TableCell>{agentName}</TableCell>
      <TableCell>
        {describeRecurrence(s.recurrence)}{" "}
        <span className="text-sm text-console-muted">({s.tz})</span>
      </TableCell>
      <TableCell>
        <StatusBadge schedule={s} />
      </TableCell>
      <TableCell>{formatInZone(s.nextDueAt, s.tz)}</TableCell>
      <TableCell>{s.lastRunId === null ? "Not yet" : "Ran"}</TableCell>
      <TableCell>
        <RowActions>
          <IconButton
            icon={PencilIcon}
            label={`Edit schedule ${label}`}
            disabled={busy}
            onClick={(e) => onEdit(e.currentTarget)}
          />
          <IconButton
            icon={s.active ? PauseIcon : PlayIcon}
            label={`${s.active ? "Pause" : "Resume"} schedule ${label}`}
            disabled={busy || adminPaused}
            description={adminPaused ? "Only a team admin can resume this schedule." : undefined}
            onClick={onToggle}
          />
          <IconButton
            icon={Trash2Icon}
            label={`Delete schedule ${label}`}
            variant="danger"
            data-remove=""
            disabled={busy}
            onClick={(e) => onDelete(eventTrigger(e))}
          />
        </RowActions>
      </TableCell>
    </TableRow>
  );
}

/** A schedule's details in the side panel (LP-5): what it sends and when, with Edit. */
function ScheduleDetails({
  schedule: s,
  agentName,
  onEdit,
}: {
  readonly schedule: Schedule;
  readonly agentName: string;
  readonly onEdit: () => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-sm">
        <dt className="text-console-muted">Prompt</dt>
        <dd className="m-0 break-words whitespace-pre-wrap">{s.prompt}</dd>
        <dt className="text-console-muted">Agent</dt>
        <dd className="m-0">{agentName}</dd>
        <dt className="text-console-muted">Repeats</dt>
        <dd className="m-0">
          {describeRecurrence(s.recurrence)} ({s.tz})
        </dd>
        <dt className="text-console-muted">Status</dt>
        <dd className="m-0">
          <StatusBadge schedule={s} />
        </dd>
        <dt className="text-console-muted">Next run</dt>
        <dd className="m-0">{formatInZone(s.nextDueAt, s.tz)}</dd>
        <dt className="text-console-muted">Last run</dt>
        <dd className="m-0">{s.lastRunId === null ? "Not yet" : "Ran"}</dd>
        <dt className="text-console-muted">Email when a run ends</dt>
        <dd className="m-0">{s.notifyEmail ? "Yes" : "No"}</dd>
      </dl>
      <div>
        <Button variant="primary" onClick={onEdit}>
          <PencilIcon aria-hidden />
          Edit
        </Button>
      </div>
    </div>
  );
}

/**
 * The member's own schedules (`/v1/schedules`, KOBE-173/175). Text is rendered as plain text.
 * List first (KOBE-999, LP-C): "Your schedules (N)" with a + for New schedule; the prompt opens
 * the schedule's details, and Edit, Pause/Resume and Delete are icons. Forms open in a side panel.
 */
export function MySchedulesPage() {
  const teamId = useTeamAccess().team.id;
  const api = useMemo(() => createSchedulesApi(teamId), [teamId]);
  const { state, reload } = useResource(() => api.list());
  const agentsState = useResource(() => api.agents());
  const mutation = useMutation();
  const panel = useEntityPanel<Schedule>();
  const view = panel.view;
  const [confirm, confirmDialog] = useConfirm();
  const focus = useFocusAfterRemoval(
    state.status === "ready" ? state.data.schedules.map((s) => s.scheduleId) : null,
    HEADING,
  );
  const agents: readonly ScheduleAgent[] =
    agentsState.state.status === "ready" ? agentsState.state.data : [];
  const nameOf = (id: string) => agents.find((a) => a.id === id)?.name ?? "Unknown agent";

  /** Opens the panel with a clean slate: an earlier error belongs to another form. */
  const fresh = (show: () => void) => {
    mutation.clear();
    show();
  };
  const create = (opener: HTMLElement | null) => fresh(() => panel.create(opener));
  // "Schedule this agent" in the agent builder (KOBE-1035, AB-19): `?agent=` opens New schedule
  // with that agent chosen, once the agents the member may schedule are read (only one of them).
  const requested = useSearchParams()?.get("agent") ?? null;
  const preset = requested !== null && agents.some((a) => a.id === requested) ? requested : null;
  const presetOpened = useRef(false);
  useEffect(() => {
    if (presetOpened.current || preset === null) return;
    presetOpened.current = true;
    create(null);
    // Once per visit, when the requested agent is known.
  }, [preset]);

  const save = async (draft: ScheduleDraft) => {
    const ok = await mutation.run(
      () => (view?.mode === "edit" ? api.update(view.item.scheduleId, draft) : api.create(draft)),
      () => "Schedule saved.",
    );
    if (ok) {
      panel.close();
      reload();
    }
  };
  const change = async (call: () => ReturnType<typeof api.pause>, notice: string) => {
    if (await mutation.run(call, () => notice)) reload();
  };
  const remove = async (s: Schedule, index: number, trigger: HTMLElement | null) => {
    const yes = await confirm(
      {
        title: "Delete this schedule?",
        description: "Conversations it already started stay.",
        confirmLabel: "Delete schedule",
      },
      trigger,
    );
    if (!yes) return;
    if (
      await mutation.run(
        () => api.remove(s.scheduleId),
        () => "Schedule deleted.",
      )
    ) {
      focus.removed(s.scheduleId, index);
      reload();
    }
  };

  return (
    <>
      <PageHeader
        title="My schedules"
        description={`A schedule sends a prompt to one of your agents on a repeat. Each run starts a conversation in the Scheduled folder. You can have up to ${MAX_ACTIVE_SCHEDULES_PER_USER} active schedules across all your teams.`}
      />
      <PageMutationStatus error={mutation.error} notice={mutation.notice} panelOpen={panel.open} />
      <ListSection
        id={HEADING}
        title="Your schedules"
        count={state.status === "ready" ? state.data.schedules.length : null}
        addLabel="New schedule"
        onAdd={create}
        addRef={panel.addRef}
      >
        <ResourceView state={state} label="your schedules">
          {({ schedules, activeCount }) =>
            schedules.length === 0 ? (
              <ListEmpty title="No schedules yet." addLabel="New schedule" onAdd={create}>
                Pick one of your <Link href="/agents">agents</Link> and create a schedule for it.
              </ListEmpty>
            ) : (
              <div ref={focus.container}>
                <p className="m-0 mb-2 text-sm text-console-muted">
                  {activeCount} of {MAX_ACTIVE_SCHEDULES_PER_USER} active schedules used.
                </p>
                <Table caption="Your schedules" hideCaption>
                  <TableHead>
                    <TableRow>
                      <TableHeader>Prompt</TableHeader>
                      <TableHeader>Agent</TableHeader>
                      <TableHeader>Repeats</TableHeader>
                      <TableHeader>Status</TableHeader>
                      <TableHeader>Next run</TableHeader>
                      <TableHeader>Last run</TableHeader>
                      <TableHeader>
                        <span className="sr-only">Actions</span>
                      </TableHeader>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {schedules.map((s, index) => (
                      <Row
                        key={s.scheduleId}
                        schedule={s}
                        agentName={nameOf(s.agentId)}
                        busy={mutation.pending}
                        onDetails={(opener) => fresh(() => panel.details(s, opener))}
                        onEdit={(opener) => fresh(() => panel.edit(s, opener))}
                        onToggle={() =>
                          void change(
                            () => (s.active ? api.pause(s.scheduleId) : api.resume(s.scheduleId)),
                            s.active ? "Schedule paused." : "Schedule resumed.",
                          )
                        }
                        onDelete={(trigger) => void remove(s, index, trigger)}
                      />
                    ))}
                  </TableBody>
                </Table>
              </div>
            )
          }
        </ResourceView>
      </ListSection>
      <EntityPanel
        open={panel.open}
        onOpenChange={panel.onOpenChange}
        returnFocus={panel.returnFocus}
        initialFocus={view?.mode === "details" ? "title" : "field"}
        title={
          view?.mode === "edit"
            ? "Edit schedule"
            : view?.mode === "details"
              ? `Schedule: ${labelOf(view.item)}`
              : "New schedule"
        }
      >
        {view?.mode === "details" && (
          <ScheduleDetails
            schedule={view.item}
            agentName={nameOf(view.item.agentId)}
            onEdit={() => panel.edit(view.item, null)}
          />
        )}
        {view && view.mode !== "details" && (
          <ScheduleForm
            key={view.mode === "edit" ? view.item.scheduleId : "new"}
            editing={view.mode === "edit" ? view.item : null}
            initialAgentId={view.mode === "edit" ? undefined : (preset ?? undefined)}
            agents={agents}
            error={mutation.error}
            pending={mutation.pending}
            onSubmit={(d) => void save(d)}
          />
        )}
      </EntityPanel>
      {confirmDialog}
    </>
  );
}
