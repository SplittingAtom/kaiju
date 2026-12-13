"use client";

import { PencilIcon, PlugZapIcon, PowerIcon, Trash2Icon, UsersIcon } from "lucide-react";
import { useState } from "react";
import {
  deleteSsoProvider,
  listSsoProviders,
  testSsoProvider,
  updateSsoProvider,
  type DiscoveryReport,
  type SsoProvider,
} from "../../../lib/admin/api/site/sso";
import {
  Badge,
  EntityPanel,
  FOCUS_RING,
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
  eventTrigger,
  useConfirm,
  useEntityPanel,
} from "../../ui/console";
import { MutationStatus } from "../error-notice";
import { ResourceView } from "../parts";
import { useFocusAfterRemoval } from "../use-focus-after-removal";
import { useMutation, useResource } from "../use-resource";
import { DiscoveryResult } from "./sso-discovery";
import { SsoProviderDetails } from "./sso-provider-details";
import { SsoProviderForm } from "./sso-provider-form";
import { SsoRequiredSection } from "./sso-required";
import { ScimPanel } from "./sso-scim";

const HEADING = "sso-providers";

function callbackBase(): string {
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  return `${origin}/api/auth/sso/callback/`;
}

/**
 * Single sign-on providers (`/v1/site/sso/providers`, spec sso-oidc-scim §4, KOBE-626): list,
 * add, edit, turn on or off, test discovery and delete. Providers from the chart's values are
 * read-only here. The page exists only while `auth.sso.enabled` is on (the nav hides it otherwise).
 * List first (KOBE-997): the + by the heading opens Add a provider in the side panel, a name opens
 * the provider's details, the row's icons edit, test, open SCIM, turn off and delete.
 */
export function SiteSsoPage() {
  const { state, reload } = useResource(listSsoProviders);
  const mutation = useMutation();
  const [confirm, confirmDialog] = useConfirm();
  const panel = useEntityPanel<SsoProvider>();
  const scim = useEntityPanel<SsoProvider>();
  const [tested, setTested] = useState<{ id: string; report: DiscoveryReport } | null>(null);
  const focus = useFocusAfterRemoval(
    state.status === "ready" ? state.data.map((p) => p.id) : null,
    HEADING,
  );

  function openAdd(trigger: EventTarget | null) {
    mutation.clear();
    panel.create(trigger);
  }

  function openEdit(p: SsoProvider, trigger?: EventTarget | null) {
    mutation.clear();
    panel.edit(p, trigger);
  }

  async function toggle(p: SsoProvider, trigger: HTMLElement | null) {
    if (p.enabled) {
      const yes = await confirm(
        {
          title: `Turn off ${p.displayName}?`,
          description: "People can no longer sign in with it, and its sign-in sessions end now.",
          confirmLabel: "Turn off",
        },
        trigger,
      );
      if (!yes) return;
    }
    const done = await mutation.run(
      () => updateSsoProvider(p.id, { enabled: !p.enabled }),
      () => `${p.displayName} is ${p.enabled ? "off" : "on"}.`,
    );
    if (done) reload();
  }

  async function test(p: SsoProvider) {
    setTested(null);
    await mutation.run(
      () => testSsoProvider(p.id),
      (report) => {
        setTested({ id: p.id, report });
        return null;
      },
    );
  }

  async function remove(p: SsoProvider, index: number, trigger: HTMLElement | null) {
    const yes = await confirm(
      {
        title: `Delete ${p.displayName}?`,
        description: "Only possible while nobody has signed in with it; otherwise turn it off.",
        confirmLabel: "Delete",
      },
      trigger,
    );
    if (!yes) return;
    if (
      await mutation.run(
        () => deleteSsoProvider(p.id),
        () => `Deleted ${p.displayName}.`,
      )
    ) {
      focus.removed(p.id, index);
      reload();
    }
  }

  const view = panel.view;
  const title =
    view === null
      ? ""
      : view.mode === "create"
        ? "Add a provider"
        : view.mode === "edit"
          ? `Edit ${view.item.displayName}`
          : view.item.displayName;

  return (
    <>
      <PageHeader
        title="Single sign-on"
        description="People sign in with your organization's identity provider. Local sign-in keeps working beside it unless you require single sign-on."
      />
      <MutationStatus error={panel.open ? null : mutation.error} notice={mutation.notice} />
      <ListSection
        id={HEADING}
        title="Providers"
        count={state.status === "ready" ? state.data.length : null}
        addLabel="Add a provider"
        onAdd={() => openAdd(document.activeElement)}
        addRef={panel.addRef}
      >
        <ResourceView state={state} label="providers">
          {(providers) =>
            providers.length === 0 ? (
              <ListEmpty
                title="No identity provider yet."
                addLabel="Add a provider"
                onAdd={() => openAdd(document.activeElement)}
              />
            ) : (
              <div ref={focus.container}>
                <Table caption="Single sign-on providers" hideCaption>
                  <TableHead>
                    <TableRow>
                      <TableHeader>Provider</TableHeader>
                      <TableHeader>Issuer</TableHeader>
                      <TableHeader>Redirect URI</TableHeader>
                      <TableHeader>Client secret</TableHeader>
                      <TableHeader>Status</TableHeader>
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
                        pending={mutation.pending}
                        report={tested?.id === p.id ? tested.report : null}
                        onDetails={(t) => panel.details(p, t)}
                        onEdit={(t) => openEdit(p, t)}
                        onToggle={(t) => void toggle(p, t)}
                        onTest={() => void test(p)}
                        onScim={(t) => scim.details(p, t)}
                        onDelete={(t) => void remove(p, index, t)}
                      />
                    ))}
                  </TableBody>
                </Table>
              </div>
            )
          }
        </ResourceView>
      </ListSection>
      <SsoRequiredSection />
      <EntityPanel
        open={panel.open}
        onOpenChange={panel.onOpenChange}
        returnFocus={panel.returnFocus}
        title={title}
      >
        {view === null ? null : view.mode === "details" ? (
          <SsoProviderDetails provider={view.item} onEdit={() => openEdit(view.item)} />
        ) : (
          <SsoProviderForm
            key={view.mode === "edit" ? view.item.id : "new"}
            {...(view.mode === "edit" ? { provider: view.item } : {})}
            callbackBase={callbackBase()}
            mutation={mutation}
            onSaved={() => {
              panel.close();
              reload();
            }}
          />
        )}
      </EntityPanel>
      <EntityPanel
        open={scim.open}
        onOpenChange={scim.onOpenChange}
        returnFocus={scim.returnFocus}
        title={
          scim.view && scim.view.mode !== "create"
            ? `SCIM provisioning: ${scim.view.item.displayName}`
            : ""
        }
        description="Your identity provider creates, updates and deactivates Kaiju accounts. Kaiju never deactivates the Owner or a site Admin this way."
      >
        {scim.view && scim.view.mode !== "create" ? (
          <ScimPanel key={scim.view.item.id} provider={scim.view.item} />
        ) : null}
      </EntityPanel>
      {confirmDialog}
    </>
  );
}

function ProviderRow({
  provider: p,
  pending,
  report,
  onDetails,
  onEdit,
  onToggle,
  onTest,
  onScim,
  onDelete,
}: {
  readonly provider: SsoProvider;
  readonly pending: boolean;
  readonly report: DiscoveryReport | null;
  readonly onDetails: (trigger: HTMLElement) => void;
  readonly onEdit: (trigger: HTMLElement) => void;
  readonly onToggle: (trigger: HTMLElement | null) => void;
  readonly onTest: () => void;
  readonly onScim: (trigger: HTMLElement) => void;
  readonly onDelete: (trigger: HTMLElement | null) => void;
}) {
  const helm = p.managedBy === "helm";
  return (
    <TableRow>
      <TableRowHeader>
        <button
          type="button"
          className={`m-0 cursor-pointer rounded-sm border-0 bg-transparent p-0 text-left font-[inherit] font-semibold text-inherit underline-offset-2 hover:underline ${FOCUS_RING}`}
          onClick={(e) => onDetails(e.currentTarget)}
        >
          {p.displayName}
        </button>
        <div className="text-sm text-console-muted">
          {p.kind === "entra" ? "Microsoft Entra ID" : "OpenID Connect"} · {p.slug}
          {helm ? (
            <>
              {" "}
              <Badge>Set in Helm values</Badge>
            </>
          ) : null}
        </div>
        {report ? <DiscoveryResult report={report} /> : null}
      </TableRowHeader>
      <TableCell>
        <code className="break-all text-sm">{p.issuer}</code>
      </TableCell>
      <TableCell>
        <code className="break-all text-sm">{p.redirectUri}</code>
      </TableCell>
      <TableCell>
        {p.clientSecret === "set" ? <Badge>Set</Badge> : <Badge tone="attention">Missing</Badge>}
      </TableCell>
      <TableCell>{p.enabled ? <Badge tone="done">On</Badge> : <Badge>Off</Badge>}</TableCell>
      <TableCell>
        <RowActions>
          <IconButton
            icon={PlugZapIcon}
            label={`Test discovery for ${p.displayName}`}
            disabled={pending}
            onClick={onTest}
          />
          <IconButton
            icon={UsersIcon}
            label={`SCIM provisioning for ${p.displayName}`}
            disabled={pending}
            onClick={(e) => onScim(e.currentTarget)}
          />
          {helm ? null : (
            <>
              <IconButton
                icon={PencilIcon}
                label={`Edit ${p.displayName}`}
                disabled={pending}
                onClick={(e) => onEdit(e.currentTarget)}
              />
              <IconButton
                icon={PowerIcon}
                label={`${p.enabled ? "Turn off" : "Turn on"} ${p.displayName}`}
                variant={p.enabled ? "danger" : "default"}
                disabled={pending}
                onClick={(e) => onToggle(eventTrigger(e))}
              />
              <IconButton
                icon={Trash2Icon}
                label={`Delete ${p.displayName}`}
                variant="danger"
                data-remove=""
                disabled={pending}
                onClick={(e) => onDelete(eventTrigger(e))}
              />
            </>
          )}
        </RowActions>
      </TableCell>
    </TableRow>
  );
}
