"use client";

import { ImageIcon, PencilIcon, Trash2Icon } from "lucide-react";
import { useEffect, useState } from "react";
import {
  deleteProvider,
  type CatalogModel,
  type ModelProvider,
} from "../../../lib/admin/api/site/models";
import {
  Button,
  EntityPanel,
  IconButton,
  ListEmpty,
  ListSection,
  Notice,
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
import { kindLabel } from "./model-kinds";
import { LogoCell, ModelLogoEditor } from "./model-logo-editor";
import { AddProviderForm, EditProviderForm } from "./model-provider-forms";

export const PROVIDERS_HEADING = "providers-heading";
const ADD = "Add a provider";
/** A definition list of label and value pairs, side by side. */
const DL = "m-0 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 [&_dd]:m-0 [&_dt]:font-medium";

/**
 * Providers (KOBE-44 over the KOBE-40 API), on the Providers tab of Models and providers
 * (KOBE-974): list first, the + adds one in the side panel, a name opens its details, the row's
 * icons edit it, change its logo or remove it (KOBE-997). API keys are write-only: the page shows
 * only whether one is set.
 */
export function ProvidersSection({
  providers,
  catalog,
  configured,
  mutation,
  panel,
  onChanged,
  focusHeading = false,
}: {
  readonly providers: readonly ModelProvider[];
  readonly catalog: readonly CatalogModel[];
  readonly configured: boolean;
  readonly mutation: Mutation;
  /** The page's panel for providers (it hides the page's error while the panel shows it). */
  readonly panel: EntityPanelState<string>;
  readonly onChanged: () => void;
  /** Takes focus to the heading when shown (the Models tab's "Go to Providers"). */
  readonly focusHeading?: boolean;
}) {
  const [confirm, confirmDialog] = useConfirm();
  useEffect(() => {
    if (focusHeading) document.getElementById(PROVIDERS_HEADING)?.focus();
  }, [focusHeading]);
  const focus = useFocusAfterRemoval(
    providers.map((p) => p.id),
    PROVIDERS_HEADING,
  );
  const view = panel.view;
  const current = view && view.mode !== "create" ? providers.find((p) => p.id === view.item) : null;
  const open = (action: () => void) => {
    mutation.clear();
    action();
  };
  const create = (opener: HTMLElement) => open(() => panel.create(opener));
  const saved = () => {
    panel.close();
    onChanged();
  };

  async function remove(p: ModelProvider, index: number, trigger: HTMLElement | null) {
    const used = catalog.filter((m) => m.providerId === p.id).length;
    const yes = await confirm(
      used > 0
        ? {
            title: `${p.name} still serves ${used} catalog model${used === 1 ? "" : "s"}.`,
            description: "The server will refuse until they are removed or re-pointed. Try anyway?",
            confirmLabel: `Remove ${p.name}`,
          }
        : {
            title: `Remove ${p.name}?`,
            description: "Its stored API key is deleted.",
            confirmLabel: `Remove ${p.name}`,
          },
      trigger,
    );
    if (!yes) return;
    const done = await mutation.run(
      () => deleteProvider(p.id),
      () => `Removed ${p.name}.`,
    );
    if (done) {
      focus.removed(p.id, index);
      onChanged();
    }
  }

  return (
    <ListSection
      id={PROVIDERS_HEADING}
      className="mt-0"
      title="Providers"
      count={providers.length}
      description="Provider API keys stay on the server and in the model gateway: sandboxes never see them, and this page never shows them again after you save one."
      {...(configured ? { addLabel: ADD, onAdd: create, addRef: panel.addRef } : {})}
    >
      {!configured && (
        <Notice tone="warn">
          <p>
            The model gateway is not configured on this site, so providers can&apos;t be added. Set
            the chart&apos;s <code>bifrost</code> values and upgrade.
          </p>
        </Notice>
      )}
      {providers.length === 0 ? (
        <ListEmpty
          title="No providers yet."
          {...(configured ? { addLabel: ADD, onAdd: create } : {})}
        >
          Add one, then publish its models on the Models tab.
        </ListEmpty>
      ) : (
        <div ref={focus.container}>
          <Table caption={`Providers (${providers.length})`} hideCaption>
            <TableHead>
              <TableRow>
                <TableHeader>Provider</TableHeader>
                <TableHeader>Kind</TableHeader>
                <TableHeader>Endpoint</TableHeader>
                <TableHeader>API key</TableHeader>
                <TableHeader>Logo</TableHeader>
                <TableHeader>
                  <span className="sr-only">Actions</span>
                </TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {providers.map((p, index) => (
                <ProviderRow
                  key={p.id}
                  provider={p}
                  mutation={mutation}
                  onDetails={(e) => open(() => panel.details(p.id, e))}
                  onEdit={(e) => open(() => panel.edit(p.id, e))}
                  onRemove={(trigger) => void remove(p, index, trigger)}
                  onLogoChanged={onChanged}
                />
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <EntityPanel
        open={view !== null && (view.mode === "create" || current != null)}
        onOpenChange={panel.onOpenChange}
        returnFocus={panel.returnFocus}
        initialFocus={view?.mode === "details" ? "title" : "field"}
        title={
          view?.mode === "create" || !current
            ? ADD
            : view?.mode === "edit"
              ? `Edit ${current.name}`
              : current.name
        }
      >
        {view?.mode === "create" ? (
          <AddProviderForm providers={providers} mutation={mutation} onAdded={saved} />
        ) : view?.mode === "edit" && current ? (
          <EditProviderForm
            key={current.id}
            provider={current}
            mutation={mutation}
            onSaved={saved}
          />
        ) : view?.mode === "details" && current ? (
          <ProviderDetails
            provider={current}
            catalog={catalog}
            onEdit={() => open(() => panel.edit(current.id, null))}
          />
        ) : null}
      </EntityPanel>
      {confirmDialog}
    </ListSection>
  );
}

function ProviderRow({
  provider: p,
  mutation,
  onDetails,
  onEdit,
  onRemove,
  onLogoChanged,
}: {
  readonly provider: ModelProvider;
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
            {p.name}
          </RowName>
          <br />
          <code className="text-sm font-normal text-console-muted">{p.id}</code>
        </TableRowHeader>
        <TableCell>{kindLabel(p.kind)}</TableCell>
        <TableCell>
          {p.baseUrl ? <code className="break-all">{p.baseUrl}</code> : "Vendor endpoint"}
          {p.allowPrivateNetwork && (
            <span className="text-sm text-console-muted"> · private network allowed</span>
          )}
        </TableCell>
        <TableCell>{p.keySet ? `Set (revision ${p.keyRevision})` : "Not set"}</TableCell>
        <TableCell>
          <LogoCell logo={p.logo} />
        </TableCell>
        <TableCell>
          <RowActions>
            <IconButton
              icon={PencilIcon}
              label={`Edit ${p.name}`}
              aria-haspopup="dialog"
              disabled={mutation.pending}
              onClick={(e) => onEdit(e.currentTarget)}
            />
            <IconButton
              icon={ImageIcon}
              label={`Logo of ${p.name}`}
              aria-expanded={logoOpen}
              onClick={() => setLogoOpen(!logoOpen)}
            />
            <IconButton
              icon={Trash2Icon}
              label={`Remove ${p.name}`}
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
          <TableCell colSpan={6}>
            <ModelLogoEditor
              target="provider"
              id={p.id}
              name={p.name}
              logo={p.logo}
              mutation={mutation}
              onChanged={onLogoChanged}
            />
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

/** A provider's details (LP-5), opened from its name; never its key, only whether one is set. */
function ProviderDetails({
  provider: p,
  catalog,
  onEdit,
}: {
  readonly provider: ModelProvider;
  readonly catalog: readonly CatalogModel[];
  readonly onEdit: (opener: HTMLElement) => void;
}) {
  const models = catalog.filter((m) => m.providerId === p.id).map((m) => m.alias);
  return (
    <div className="flex flex-col gap-3">
      <div>
        <Button size="sm" onClick={(e) => onEdit(e.currentTarget)}>
          <PencilIcon aria-hidden />
          Edit<span className="sr-only"> {p.name}</span>
        </Button>
      </div>
      <dl className={DL}>
        <dt>ID</dt>
        <dd>
          <code>{p.id}</code>
        </dd>
        <dt>Kind</dt>
        <dd>{kindLabel(p.kind)}</dd>
        <dt>Endpoint</dt>
        <dd className="break-all">{p.baseUrl ? <code>{p.baseUrl}</code> : "Vendor endpoint"}</dd>
        <dt>Private network</dt>
        <dd>{p.allowPrivateNetwork ? "Allowed" : "Not allowed"}</dd>
        {p.kind === "anthropic" && (
          <>
            <dt>Gateway prompt caching</dt>
            <dd>{p.promptCacheAutoInject ? "On" : "Off"}</dd>
          </>
        )}
        <dt>API key</dt>
        <dd>{p.keySet ? `Set (revision ${p.keyRevision})` : "Not set"}</dd>
        <dt>Logo</dt>
        <dd>
          <LogoCell logo={p.logo} />
        </dd>
        <dt>Catalog models</dt>
        <dd>{models.length === 0 ? "None" : models.join(", ")}</dd>
      </dl>
    </div>
  );
}
