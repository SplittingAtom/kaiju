"use client";

import { PanelRightOpenIcon } from "lucide-react";
import Link from "next/link";
import { useState, type RefObject } from "react";
import { draftHref } from "./draft-href";
import { NewDraft } from "./new-draft";
import { useOpenBesideChat } from "./open-beside-chat";
import { listDrafts, type DraftSummary } from "../../lib/skills/drafts-api";
import {
  Badge,
  Button,
  EntityPanel,
  IconButton,
  ListEmpty,
  ListSection,
  RowActions,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  useEntityPanel,
} from "../ui/console";
import { useTeamAccess } from "../admin/console-context";
import { ErrorNotice, MutationStatus } from "../admin/error-notice";
import { DateTime } from "../admin/parts";
import { useMutation, useResource } from "../admin/use-resource";

export { draftHref } from "./draft-href";

/** The list's heading (focus target when the panel's opener is gone). */
const HEADING = "workbench-drafts";

/**
 * The Workbench tab (KOBE-321, SK11): the caller's drafts in the active team and, for Builders and
 * Team admins, the drafts others shared with them. List first (KOBE-999, LP-C): "Drafts (N)" with
 * a + that opens New draft (start, upload, import) in a side panel; a start opens the draft.
 */
export function WorkbenchList() {
  const access = useTeamAccess();
  const teamId = access.team.id;
  const canCreate = access.permissions.includes("team.personal.create");
  const panel = useEntityPanel<never>();
  const create = canCreate ? { addLabel: "New draft", onAdd: panel.create } : {};
  return (
    <>
      {!canCreate && (
        <p className="m-0 mb-4 text-sm text-console-muted">
          Your role in {access.team.name} doesn&apos;t allow writing skills.
        </p>
      )}
      <Drafts teamId={teamId} create={create} addRef={panel.addRef} />
      <EntityPanel
        open={panel.open}
        onOpenChange={panel.onOpenChange}
        returnFocus={panel.returnFocus}
        title="New draft"
        description="Start blank or from a template, or upload or import a skill. The draft opens when it is made."
      >
        <NewDraft teamId={teamId} onOpened={panel.close} />
      </EntityPanel>
    </>
  );
}

function Drafts({
  teamId,
  create,
  addRef,
}: {
  readonly teamId: string;
  readonly create: {
    readonly addLabel?: string;
    readonly onAdd?: (opener: HTMLElement) => void;
  };
  readonly addRef: RefObject<HTMLButtonElement | null>;
}) {
  const { state } = useResource(() => listDrafts(teamId));
  const [more, setMore] = useState<{ drafts: readonly DraftSummary[]; next: string | null }>({
    drafts: [],
    next: null,
  });
  const mutation = useMutation();
  // KOBE-963: only over the chat, where there is a conversation to open the builder beside.
  const openBeside = useOpenBesideChat();
  const drafts = state.status === "ready" ? [...state.data.drafts, ...more.drafts] : [];
  const next =
    state.status !== "ready" ? null : more.drafts.length > 0 ? more.next : state.data.next;
  return (
    <ListSection
      id={HEADING}
      title="Drafts"
      count={state.status === "ready" ? (next ? `${drafts.length}+` : drafts.length) : null}
      addRef={addRef}
      {...create}
    >
      {state.status === "loading" && <p role="status">Loading drafts…</p>}
      {state.status === "error" && <ErrorNotice error={state.error} />}
      {state.status === "ready" &&
        (drafts.length === 0 ? (
          <ListEmpty title="No drafts yet." {...create} />
        ) : (
          <Table caption="Drafts" hideCaption>
            <TableHead>
              <TableRow>
                <TableHeader>Draft</TableHeader>
                <TableHeader>Sharing</TableHeader>
                <TableHeader>Changed</TableHeader>
                {openBeside && (
                  <TableHeader>
                    <span className="sr-only">Actions</span>
                  </TableHeader>
                )}
              </TableRow>
            </TableHead>
            <TableBody>
              {drafts.map((d) => (
                <TableRow key={d.id}>
                  <TableRowHeader>
                    <Link href={draftHref(d.id)}>{d.name}</Link>
                  </TableRowHeader>
                  <TableCell>
                    {d.mine ? (
                      d.shared ? (
                        <Badge tone="running">Shared with team builders</Badge>
                      ) : (
                        <Badge>Private</Badge>
                      )
                    ) : (
                      <Badge tone="accent">Shared with you</Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    <DateTime value={d.updatedAt} compact />
                  </TableCell>
                  {openBeside && (
                    <TableCell>
                      <RowActions>
                        <IconButton
                          icon={PanelRightOpenIcon}
                          label={`Open beside chat: ${d.name}`}
                          onClick={() => openBeside(d.id)}
                        />
                      </RowActions>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ))}
      {next && (
        <div className="my-3">
          <Button
            disabled={mutation.pending}
            onClick={() =>
              mutation.run(async () => {
                const res = await listDrafts(teamId, next);
                if (res.ok)
                  setMore((m) => ({
                    drafts: [...m.drafts, ...res.data.drafts],
                    next: res.data.next,
                  }));
                return res;
              })
            }
          >
            Show more drafts
          </Button>
        </div>
      )}
      <MutationStatus error={mutation.error} notice={null} />
    </ListSection>
  );
}
