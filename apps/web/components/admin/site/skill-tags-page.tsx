"use client";

import { ArchiveIcon, ArchiveRestoreIcon, PencilIcon } from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import {
  TAG_PATTERN,
  createTopicTag,
  listCatalogTags,
  updateTopicTag,
  type CatalogTag,
} from "../../../lib/admin/api/site/skill-tags";
import {
  Badge,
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
  useEntityPanel,
  type EntityPanelState,
} from "../../ui/console";
import { ErrorNotice, PageMutationStatus } from "../error-notice";
import { ResourceView } from "../parts";
import { useMutation, useResource, type Mutation } from "../use-resource";
import { CatalogTagsSection, DefaultSyncsSection } from "./skill-catalog-tags";

const TAG_HINT = "Lowercase letters, digits and hyphens, up to 32 characters.";

/**
 * Catalog tags (KOBE-314, SK5–SK8): the topic vocabulary, each catalog skill's tags (the Default
 * system tag puts a skill in every team), Default moves to a new major and the Default syncs.
 */
export function SkillTagsPage() {
  const tags = useResource(() => listCatalogTags());
  const mutation = useMutation();
  // Bumping `generation` reloads the catalog and syncs after a tag change.
  const [generation, setGeneration] = useState(0);
  const changed = () => {
    tags.reload();
    setGeneration((g) => g + 1);
  };
  const panel = useEntityPanel<CatalogTag>();
  const view = panel.view;
  const topicCount =
    tags.state.status === "ready" ? tags.state.data.filter((t) => t.kind === "topic").length : null;
  const add = (trigger: HTMLElement | null) => {
    mutation.clear();
    panel.create(trigger);
  };
  return (
    <>
      <PageHeader
        title="Skill tags"
        description="Topic tags drive catalog browsing. The Default system tag installs a skill in every team (On by default, tracking its major) except teams that removed it; new teams get it too. A topic tag can get its skills from a git repository: add it in Skills Repos. Removing Default keeps the skill installed in each team, as a team install."
      />
      <PageMutationStatus error={mutation.error} notice={mutation.notice} panelOpen={panel.open} />
      <ListSection
        id="topic-tags"
        title="Topic tags"
        count={topicCount}
        addLabel="Add a topic tag"
        onAdd={add}
        addRef={panel.addRef}
      >
        <ResourceView state={tags.state} label="tags">
          {(all) => (
            <TopicTags
              tags={all}
              mutation={mutation}
              panel={panel}
              onAdd={add}
              onChanged={changed}
            />
          )}
        </ResourceView>
      </ListSection>
      <EntityPanel
        open={panel.open}
        onOpenChange={panel.onOpenChange}
        returnFocus={panel.returnFocus}
        title={view?.mode === "edit" ? `Rename ${view.item.name}` : "Add a topic tag"}
        description={TAG_HINT}
      >
        {view?.mode === "edit" ? (
          <TagForm
            key={view.item.id}
            tag={view.item}
            mutation={mutation}
            onSaved={() => {
              panel.close();
              changed();
            }}
          />
        ) : (
          <TagForm
            mutation={mutation}
            onSaved={() => {
              panel.close();
              changed();
            }}
          />
        )}
      </EntityPanel>
      <ResourceView state={tags.state} label="tags">
        {(all) => (
          <CatalogTagsSection
            key={`catalog-${generation}`}
            tags={all}
            mutation={mutation}
            onChanged={() => setGeneration((g) => g + 1)}
          />
        )}
      </ResourceView>
      <DefaultSyncsSection key={`syncs-${generation}`} />
    </>
  );
}

/** A new topic tag's name, or a tag's new name (`tag`). */
function TagForm({
  tag,
  mutation,
  onSaved,
}: {
  readonly tag?: CatalogTag;
  readonly mutation: Mutation;
  readonly onSaved: () => void;
}) {
  const [name, setName] = useState(tag?.name ?? "");
  const [error, setError] = useState<string | null>(null);
  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const clean = name.trim();
    if (!TAG_PATTERN.test(clean)) {
      setError(TAG_HINT);
      return;
    }
    setError(null);
    const done = tag
      ? await mutation.run(
          () => updateTopicTag(tag.id, { name: clean }),
          (r) => `Saved the topic tag ${r.tag.name}.`,
        )
      : await mutation.run(
          () => createTopicTag(clean),
          () => `Added the topic tag ${clean}.`,
        );
    if (done) onSaved();
  }
  return (
    <form
      onSubmit={onSubmit}
      aria-label={tag ? `Rename ${tag.name}` : "Add a topic tag"}
      className="flex flex-col gap-3"
    >
      <Field label={tag ? "Name" : "New topic tag"} error={error}>
        <TextInput
          required
          maxLength={32}
          spellCheck={false}
          autoComplete="off"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      {mutation.error && <ErrorNotice error={mutation.error} />}
      <div>
        <Button type="submit" variant="primary" loading={mutation.pending}>
          {tag ? "Save name" : "Add tag"}
        </Button>
      </div>
    </form>
  );
}

function TopicTags({
  tags,
  mutation,
  panel,
  onAdd,
  onChanged,
}: {
  readonly tags: readonly CatalogTag[];
  readonly mutation: Mutation;
  readonly panel: EntityPanelState<CatalogTag>;
  readonly onAdd: (trigger: HTMLElement | null) => void;
  readonly onChanged: () => void;
}) {
  const topic = tags.filter((t) => t.kind === "topic");
  if (topic.length === 0) {
    return <ListEmpty title="No topic tags yet." addLabel="Add a topic tag" onAdd={onAdd} />;
  }

  async function setStatus(tag: CatalogTag, status: "active" | "retired") {
    const done = await mutation.run(
      () => updateTopicTag(tag.id, { status }),
      (r) => `Saved the topic tag ${r.tag.name}.`,
    );
    if (done) onChanged();
  }

  return (
    <Table caption="Topic tags" hideCaption>
      <TableHead>
        <TableRow>
          <TableHeader>Tag</TableHeader>
          <TableHeader>Status</TableHeader>
          <TableHeader>Skills come from</TableHeader>
          <TableHeader>
            <span className="sr-only">Actions</span>
          </TableHeader>
        </TableRow>
      </TableHead>
      <TableBody>
        {topic.map((tag) => (
          <TableRow key={tag.id}>
            <TableRowHeader>
              <code className="font-normal">{tag.name}</code>
            </TableRowHeader>
            <TableCell>
              {tag.status === "active" ? "Active" : <Badge tone="attention">Retired</Badge>}
            </TableCell>
            <TableCell>
              {tag.repo ? (
                <Link href="/admin/site/skill-repos">
                  {tag.repo.decides ? "Its repository" : "By hand; repository not confirmed"}
                </Link>
              ) : (
                "By hand"
              )}
            </TableCell>
            <TableCell>
              <RowActions>
                <IconButton
                  icon={PencilIcon}
                  label={`Rename ${tag.name}`}
                  onClick={(e) => {
                    mutation.clear();
                    panel.edit(tag, e.currentTarget);
                  }}
                />
                {tag.status === "active" ? (
                  <IconButton
                    icon={ArchiveIcon}
                    label={`Retire ${tag.name}`}
                    disabled={mutation.pending}
                    onClick={() => void setStatus(tag, "retired")}
                  />
                ) : (
                  <IconButton
                    icon={ArchiveRestoreIcon}
                    label={`Restore ${tag.name}`}
                    disabled={mutation.pending}
                    onClick={() => void setStatus(tag, "active")}
                  />
                )}
              </RowActions>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
