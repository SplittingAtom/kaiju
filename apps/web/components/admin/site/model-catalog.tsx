"use client";

import { ImageIcon, PencilIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import {
  deleteCatalogModel,
  type CatalogModel,
  type ModelProvider,
  type TokenDefaults,
} from "../../../lib/admin/api/site/models";
import {
  Badge,
  Button,
  EmptyState,
  EntityPanel,
  IconButton,
  ListEmpty,
  ListSection,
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
  type EntityPanelState,
} from "../../ui/console";
import { useFocusAfterRemoval } from "../use-focus-after-removal";
import type { Mutation } from "../use-resource";
import { AddCatalogForm, EditCatalogForm } from "./model-catalog-forms";
import { LogoCell, ModelLogoEditor } from "./model-logo-editor";
import { limitsText } from "./model-limits";
import { PricesCell } from "./model-prices";
import { thinkingText } from "./model-thinking";
import { audioPriceText, isTranscription } from "./model-dictation";

export const MODELS_HEADING = "catalog-heading";
const ADD = "Add a model";
/** A definition list of label and value pairs, side by side. */
const DL = "m-0 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 [&_dd]:m-0 [&_dt]:font-medium";

/**
 * The model catalog (D30 "ceiling"), on the Models tab of Models and providers (KOBE-974):
 * aliases such as `fast` or `kimi`, each mapped to a provider and one of its model ids. Teams
 * enable a subset; agents and threads name the alias. List first (KOBE-997): the + adds a model
 * in the side panel, an alias opens its details, the row's icons edit it, change its logo or
 * remove it. With no provider yet, the empty list sends the admin to the Providers tab.
 */
export function CatalogSection({
  catalog,
  providers,
  tokenDefaults,
  mutation,
  panel,
  onChanged,
  onGoToProviders,
}: {
  readonly catalog: readonly CatalogModel[];
  readonly providers: readonly ModelProvider[];
  /** What models without their own limits get (KOBE-259); absent from an older server. */
  readonly tokenDefaults: TokenDefaults | undefined;
  readonly mutation: Mutation;
  /** The page's panel for models (it hides the page's error while the panel shows it). */
  readonly panel: EntityPanelState<string>;
  readonly onChanged: () => void;
  /** Switches to the Providers tab (a model needs a provider first). */
  readonly onGoToProviders: () => void;
}) {
  const [confirm, confirmDialog] = useConfirm();
  const focus = useFocusAfterRemoval(
    catalog.map((m) => m.alias),
    MODELS_HEADING,
  );
  const providerName = (id: string) => providers.find((p) => p.id === id)?.name ?? id;
  const view = panel.view;
  const current =
    view && view.mode !== "create" ? catalog.find((m) => m.alias === view.item) : null;
  const open = (action: () => void) => {
    mutation.clear();
    action();
  };
  const create = (opener: HTMLElement) => open(() => panel.create(opener));
  const saved = () => {
    panel.close();
    onChanged();
  };
  const noProviders = providers.length === 0;

  async function remove(m: CatalogModel, index: number, trigger: HTMLElement | null) {
    const yes = await confirm(
      {
        title: `Remove ${m.alias} from the catalog?`,
        description:
          "Every team that enabled it loses it, and conversations that chose it stop until they pick another model.",
        confirmLabel: `Remove ${m.alias}`,
      },
      trigger,
    );
    if (!yes) return;
    const done = await mutation.run(
      () => deleteCatalogModel(m.alias),
      () => `Removed ${m.alias} from the catalog.`,
    );
    if (done) {
      focus.removed(m.alias, index);
      onChanged();
    }
  }

  return (
    <ListSection
      id={MODELS_HEADING}
      className="mt-0"
      title="Models"
      count={catalog.length}
      description="The catalog is the ceiling for teams: team admins enable a subset and pick their default, and people choose among those per conversation. An alias is what agents and threads name, so re-pointing it to another model changes it everywhere at once."
      addLabel={ADD}
      onAdd={create}
      addDisabled={noProviders}
      {...(noProviders ? { addDescription: "Add a provider first" } : {})}
      addRef={panel.addRef}
    >
      {catalog.length === 0 ? (
        noProviders ? (
          <EmptyState
            title="Add a provider first."
            action={
              <Button variant="primary" onClick={onGoToProviders}>
                Go to Providers
              </Button>
            }
          >
            A model in the catalog is served by a provider. Add one on the Providers tab, then come
            back to publish its models.
          </EmptyState>
        ) : (
          <ListEmpty
            title="The catalog is empty: no team can use a model yet."
            addLabel={ADD}
            onAdd={create}
          />
        )
      ) : (
        <div ref={focus.container}>
          <Table caption={`Catalog models (${catalog.length})`} hideCaption>
            <TableHead>
              <TableRow>
                <TableHeader>Alias</TableHeader>
                <TableHeader>Shown as</TableHeader>
                <TableHeader>Provider</TableHeader>
                <TableHeader>Model</TableHeader>
                <TableHeader>Input</TableHeader>
                <TableHeader>Limits</TableHeader>
                <TableHeader>Prices per million tokens</TableHeader>
                <TableHeader>Logo</TableHeader>
                <TableHeader>
                  <span className="sr-only">Actions</span>
                </TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {catalog.map((m, index) => (
                <CatalogRow
                  key={m.alias}
                  model={m}
                  providerName={providerName(m.providerId)}
                  tokenDefaults={tokenDefaults}
                  mutation={mutation}
                  onDetails={(e) => open(() => panel.details(m.alias, e))}
                  onEdit={(e) => open(() => panel.edit(m.alias, e))}
                  onRemove={(trigger) => void remove(m, index, trigger)}
                  onLogoChanged={onChanged}
                />
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <EntityPanel
        open={view !== null && ((view.mode === "create" && !noProviders) || current != null)}
        onOpenChange={panel.onOpenChange}
        returnFocus={panel.returnFocus}
        initialFocus={view?.mode === "details" ? "title" : "field"}
        title={
          view?.mode === "create" || !current
            ? ADD
            : view?.mode === "edit"
              ? `Edit ${current.alias}`
              : current.alias
        }
      >
        {view?.mode === "create" ? (
          <AddCatalogForm
            providers={providers}
            tokenDefaults={tokenDefaults}
            mutation={mutation}
            onAdded={saved}
          />
        ) : view?.mode === "edit" && current ? (
          <EditCatalogForm
            key={current.alias}
            model={current}
            providers={providers}
            tokenDefaults={tokenDefaults}
            mutation={mutation}
            onSaved={saved}
          />
        ) : view?.mode === "details" && current ? (
          <CatalogDetails
            model={current}
            providerName={providerName(current.providerId)}
            tokenDefaults={tokenDefaults}
            onEdit={() => open(() => panel.edit(current.alias, null))}
          />
        ) : null}
      </EntityPanel>
      {confirmDialog}
    </ListSection>
  );
}

const inputText = (m: CatalogModel) =>
  isTranscription(m) ? "Audio" : m.inputModalities.includes("image") ? "Text, images" : "Text";

function CatalogRow({
  model: m,
  providerName,
  tokenDefaults,
  mutation,
  onDetails,
  onEdit,
  onRemove,
  onLogoChanged,
}: {
  readonly model: CatalogModel;
  readonly providerName: string;
  readonly tokenDefaults: TokenDefaults | undefined;
  readonly mutation: Mutation;
  readonly onDetails: (opener: HTMLElement) => void;
  readonly onEdit: (opener: HTMLElement) => void;
  readonly onRemove: (trigger: HTMLElement | null) => void;
  readonly onLogoChanged: () => void;
}) {
  const [logoOpen, setLogoOpen] = useState(false);
  return (
    <>
      <TableRow>
        <TableRowHeader>
          <RowName aria-haspopup="dialog" onClick={(e) => onDetails(e.currentTarget)}>
            <code>{m.alias}</code>
          </RowName>
          {isTranscription(m) && (
            <>
              {" "}
              <Badge>Dictation</Badge>
            </>
          )}
        </TableRowHeader>
        <TableCell>{m.label ?? "—"}</TableCell>
        <TableCell>{providerName}</TableCell>
        <TableCell>
          <code className="break-all">{m.model}</code>
          <br />
          <span className="text-sm text-console-muted">
            Gateway id <code className="break-all">{m.gatewayModel}</code>
          </span>
        </TableCell>
        <TableCell>{inputText(m)}</TableCell>
        <TableCell>
          {isTranscription(m) ? "—" : limitsText(m, tokenDefaults)}
          {!isTranscription(m) && thinkingText(m) !== "" && (
            <>
              <br />
              <span className="text-sm text-console-muted">{thinkingText(m)}</span>
            </>
          )}
        </TableCell>
        <TableCell>{isTranscription(m) ? audioPriceText(m) : <PricesCell model={m} />}</TableCell>
        <TableCell>
          <LogoCell logo={m.logo} />
        </TableCell>
        <TableCell>
          <RowActions>
            <IconButton
              icon={PencilIcon}
              label={`Edit ${m.alias}`}
              aria-haspopup="dialog"
              disabled={mutation.pending}
              onClick={(e) => onEdit(e.currentTarget)}
            />
            <IconButton
              icon={ImageIcon}
              label={`Logo of ${m.alias}`}
              aria-expanded={logoOpen}
              onClick={() => setLogoOpen(!logoOpen)}
            />
            <IconButton
              icon={Trash2Icon}
              label={`Remove ${m.alias}`}
              variant="danger"
              data-remove=""
              disabled={mutation.pending}
              onClick={(e) => onRemove(eventTrigger(e))}
            />
          </RowActions>
        </TableCell>
      </TableRow>
      {logoOpen && (
        <TableRow>
          <TableCell colSpan={9}>
            <ModelLogoEditor
              target="model"
              id={m.alias}
              name={m.label ?? m.alias}
              logo={m.logo}
              mutation={mutation}
              onChanged={onLogoChanged}
            />
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

/** A catalog model's details (LP-5), opened from its alias. */
function CatalogDetails({
  model: m,
  providerName,
  tokenDefaults,
  onEdit,
}: {
  readonly model: CatalogModel;
  readonly providerName: string;
  readonly tokenDefaults: TokenDefaults | undefined;
  readonly onEdit: (opener: HTMLElement) => void;
}) {
  const thinking = thinkingText(m);
  return (
    <div className="flex flex-col gap-3">
      <div>
        <Button size="sm" onClick={(e) => onEdit(e.currentTarget)}>
          <PencilIcon aria-hidden />
          Edit<span className="sr-only"> {m.alias}</span>
        </Button>
      </div>
      <dl className={DL}>
        <dt>Shown as</dt>
        <dd>{m.label ?? "—"}</dd>
        <dt>Used for</dt>
        <dd>{isTranscription(m) ? "Dictation (not in Workspace model lists)" : "Chat"}</dd>
        <dt>Provider</dt>
        <dd>{providerName}</dd>
        <dt>Model</dt>
        <dd className="break-all">
          <code>{m.model}</code>
        </dd>
        <dt>Gateway id</dt>
        <dd className="break-all">
          <code>{m.gatewayModel}</code>
        </dd>
        <dt>Input</dt>
        <dd>{inputText(m)}</dd>
        {isTranscription(m) ? (
          <>
            <dt>Price</dt>
            <dd>{audioPriceText(m)}</dd>
          </>
        ) : (
          <>
            <dt>Limits</dt>
            <dd>{limitsText(m, tokenDefaults)}</dd>
            <dt>Prices per million tokens</dt>
            <dd>
              <PricesCell model={m} />
            </dd>
          </>
        )}
        {thinking !== "" && (
          <>
            <dt>Thinking</dt>
            <dd>{thinking}</dd>
          </>
        )}
        <dt>Logo</dt>
        <dd>
          <LogoCell logo={m.logo} />
        </dd>
      </dl>
    </div>
  );
}
