"use client";

import { Trash2Icon } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  HASH_PATTERN,
  REASON_MAX,
  blockSkillHash,
  listBlockedSkills,
  unblockSkillHash,
  type BlockedSkill,
} from "../../../lib/admin/api/site/skill-blocklist";
import {
  Button,
  EntityPanel,
  Field,
  IconButton,
  ListEmpty,
  ListSection,
  PageHeader,
  RowActions,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  TextInput,
  eventTrigger,
  useConfirm,
  useEntityPanel,
  type EntityPanelState,
} from "../../ui/console";
import { ErrorNotice, MutationStatus } from "../error-notice";
import { DateTime, ResourceView } from "../parts";
import { useFocusAfterRemoval } from "../use-focus-after-removal";
import { useMutation, useResource, type Mutation } from "../use-resource";
import { SkillRescansSection } from "./skill-rescans-section";

/** The list's heading: focus lands here after a removal (the list reloads from its first page). */
const HEADING = "blocked-hashes";

/**
 * The site skill blocklist (spec D22; `/v1/site/skill-blocklist`, KOBE-81): bundle hashes
 * that can't be uploaded, approved or run in any team. Takes effect at once for existing versions.
 */
export function SkillBlocklistPage() {
  // Bumping `generation` reloads the list from its first page.
  const [generation, setGeneration] = useState(0);
  const mutation = useMutation();
  const panel = useEntityPanel<never>();
  return (
    <>
      <PageHeader
        title="Skill blocklist"
        description="A skill bundle is identified by the SHA-256 of its canonical bundle, shown on each skill version. Blocking a hash stops that exact bundle everywhere on the site: it can't be uploaded again or approved by a team, and versions already uploaded are left out of runs from the next run on, in every team. Removing the hash lifts the block."
      />
      <MutationStatus error={panel.open ? null : mutation.error} notice={mutation.notice} />
      <BlockedList
        generation={generation}
        mutation={mutation}
        panel={panel}
        onRemoved={() => setGeneration((g) => g + 1)}
      />
      <EntityPanel
        open={panel.open}
        onOpenChange={panel.onOpenChange}
        returnFocus={panel.returnFocus}
        title="Block a hash"
        description="The bundle can't be uploaded or approved again, and existing versions leave runs."
      >
        <BlockForm
          mutation={mutation}
          onAdded={() => {
            panel.close();
            setGeneration((g) => g + 1);
          }}
        />
      </EntityPanel>
      <SkillRescansSection />
    </>
  );
}

function BlockForm({
  mutation,
  onAdded,
}: {
  readonly mutation: Mutation;
  readonly onAdded: () => void;
}) {
  const [hash, setHash] = useState("");
  const [reason, setReason] = useState("");
  const [hashError, setHashError] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const clean = hash.trim().toLowerCase();
    if (!HASH_PATTERN.test(clean)) {
      setHashError("A SHA-256 hash is 64 hexadecimal characters.");
      return;
    }
    setHashError(null);
    const done = await mutation.run(
      () => blockSkillHash(clean, reason.trim()),
      () => "Blocked. Existing versions with that hash are unusable from now on.",
    );
    if (done) {
      setHash("");
      setReason("");
      onAdded();
    }
  }

  return (
    <form onSubmit={onSubmit} aria-label="Block a hash" className="flex flex-col gap-3">
      <Field label="Bundle hash (SHA-256)" error={hashError}>
        <TextInput
          required
          maxLength={80}
          spellCheck={false}
          autoComplete="off"
          className="w-full font-mono"
          value={hash}
          onChange={(e) => setHash(e.target.value)}
        />
      </Field>
      <Field label="Reason">
        <TextInput
          required
          maxLength={REASON_MAX}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      {mutation.error && <ErrorNotice error={mutation.error} />}
      <div>
        <Button type="submit" variant="primary" loading={mutation.pending}>
          Block hash
        </Button>
      </div>
    </form>
  );
}

function BlockedList({
  generation,
  mutation,
  panel,
  onRemoved,
}: {
  /** Bumped after a change: the list reloads from its first page. */
  readonly generation: number;
  readonly mutation: Mutation;
  readonly panel: EntityPanelState<never>;
  readonly onRemoved: () => void;
}) {
  const { state, reload } = useResource(() => listBlockedSkills());
  const [more, setMore] = useState<{
    readonly entries: readonly BlockedSkill[];
    readonly cursor: string | null;
  } | null>(null);
  const paging = useMutation();
  const shown = useRef(generation);
  useEffect(() => {
    if (shown.current === generation) return;
    shown.current = generation;
    setMore(null);
    reload();
  }, [generation, reload]);
  const [confirm, confirmDialog] = useConfirm();
  const add = (trigger: EventTarget | null) => {
    mutation.clear();
    panel.create(trigger);
  };
  const loaded =
    state.status === "ready" ? state.data.entries.length + (more?.entries.length ?? 0) : null;
  const focus = useFocusAfterRemoval(
    state.status === "ready"
      ? [...state.data.entries, ...(more?.entries ?? [])].map((e) => e.contentHash)
      : null,
    HEADING,
  );
  const hasMore = state.status === "ready" && (more ? more.cursor : state.data.nextCursor) !== null;

  return (
    <ListSection
      id={HEADING}
      title="Blocked skill hashes"
      count={loaded === null ? null : hasMore ? `${loaded}+` : loaded}
      addLabel="Block a hash"
      onAdd={() => add(document.activeElement)}
      addRef={panel.addRef}
    >
      <ResourceView state={state} label="blocked hashes">
        {(first) => {
          const entries = [...first.entries, ...(more?.entries ?? [])];
          const cursor = more ? more.cursor : first.nextCursor;

          async function remove(entry: BlockedSkill, index: number, trigger: HTMLElement | null) {
            const yes = await confirm(
              {
                title: `Remove ${entry.contentHash.slice(0, 12)}… from the blocklist?`,
                confirmLabel: "Remove from blocklist",
              },
              trigger,
            );
            if (!yes) return;
            const done = await mutation.run(
              () => unblockSkillHash(entry.contentHash),
              () => "Removed from the blocklist.",
            );
            if (done) {
              focus.removed(entry.contentHash, index);
              onRemoved();
            }
          }

          async function loadMore() {
            if (!cursor) return;
            await paging.run(async () => {
              const res = await listBlockedSkills(cursor);
              if (res.ok) {
                setMore({
                  entries: [...(more?.entries ?? []), ...res.data.entries],
                  cursor: res.data.nextCursor,
                });
              }
              return res;
            });
          }

          if (entries.length === 0) {
            return (
              <>
                <ListEmpty
                  title="No hashes are blocked."
                  addLabel="Block a hash"
                  onAdd={() => add(document.activeElement)}
                />
                {confirmDialog}
              </>
            );
          }
          return (
            <div>
              <Table caption="Blocked skill hashes" hideCaption>
                <TableHead>
                  <TableRow>
                    <TableHeader>Hash</TableHeader>
                    <TableHeader>Reason</TableHeader>
                    <TableHeader>Added</TableHeader>
                    <TableHeader>
                      <span className="sr-only">Actions</span>
                    </TableHeader>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {entries.map((e, index) => (
                    <TableRow key={e.contentHash}>
                      <TableRowHeader>
                        <code className="break-all font-normal">{e.contentHash}</code>
                      </TableRowHeader>
                      <TableCell>{e.reason}</TableCell>
                      <TableCell className="whitespace-nowrap">
                        <DateTime value={e.addedAt} />
                      </TableCell>
                      <TableCell>
                        <RowActions>
                          <IconButton
                            icon={Trash2Icon}
                            variant="danger"
                            label={`Remove ${e.contentHash.slice(0, 12)}… from the blocklist`}
                            disabled={mutation.pending}
                            data-remove=""
                            onClick={(ev) => void remove(e, index, eventTrigger(ev))}
                          />
                        </RowActions>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <MutationStatus error={paging.error} notice={null} />
              {cursor ? (
                <Button disabled={paging.pending} onClick={() => void loadMore()}>
                  Load more
                </Button>
              ) : null}
              {confirmDialog}
            </div>
          );
        }}
      </ResourceView>
    </ListSection>
  );
}
