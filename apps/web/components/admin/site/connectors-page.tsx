"use client";

import { useEffect, useRef, useState } from "react";
import {
  listConnectors,
  removeConnector,
  type Connector,
} from "../../../lib/admin/api/site/connectors";
import {
  EntityPanel,
  ListEmpty,
  ListSection,
  PageHeader,
  useConfirm,
  useEntityPanel,
} from "../../ui/console";
import { PageMutationStatus } from "../error-notice";
import { ResourceView } from "../parts";
import { useFocusAfterRemoval } from "../use-focus-after-removal";
import { useMutation, useResource } from "../use-resource";
import { OauthReturnNotice, useOauthReturn } from "../oauth-return";
import { ConnectorDetails } from "./connector-details";
import { ConnectorForm } from "./connector-form";
import { SiteKeyPanel } from "./connector-site-key";
import { needsReview } from "./connector-reprobe";
import { ConnectorTable, type ConnectorRowHandlers } from "./connector-table";
import { ToolReviewPanel } from "./connector-tool-review";

/** The list's heading: focus lands here when a removal empties the list. */
const HEADING = "registered-connectors";
const ADD = "Register a connector";

/**
 * The site connector registry (spec D6, D27; `/v1/site/connectors`, KOBE-100): the MCP servers
 * teams may enable. List first (KOBE-997, KOBE-973): the + by the heading registers one in the
 * side panel, a connector's name opens its details there, and the row's icons edit, review,
 * re-probe and remove it.
 */
export function ConnectorsPage() {
  const { state, reload } = useResource(() => listConnectors());
  const mutation = useMutation();
  const [confirm, confirmDialog] = useConfirm();
  // Back from connecting the admin's own account (KOBE-835): reopen that connector's details.
  const returned = useOauthReturn();
  // The panel holds the connector's id: its view follows the latest list after a reload.
  const panel = useEntityPanel<string>();
  const [reviewing, setReviewing] = useState<Connector | null>(null);
  const [keyFor, setKeyFor] = useState<string | null>(null);
  // Bumped by a Re-probe so an open review loads the tools again (KOBE-430).
  const [reviewRound, setReviewRound] = useState(0);
  const connectors = state.status === "ready" ? state.data : null;
  const focus = useFocusAfterRemoval(connectors?.map((c) => c.id) ?? null, HEADING);
  const find = (id: string | null | undefined) => connectors?.find((c) => c.id === id);
  const view = panel.view;
  const panelConnector = view && view.mode !== "create" ? find(view.item) : undefined;
  // Looked up in the latest list, so the panel shows the hint the last save returned.
  const keyConnector = keyFor !== null ? find(keyFor) : undefined;
  const siteKeyConnector = keyConnector?.credentialSource === "site" ? keyConnector : undefined;
  const panelOpen = view !== null && (view.mode === "create" || panelConnector !== undefined);

  // The OAuth return opens that connector's details once the list is in (KOBE-835).
  const reopened = useRef(false);
  useEffect(() => {
    if (reopened.current || !returned?.connectorId || connectors === null) return;
    reopened.current = true;
    if (connectors.some((c) => c.id === returned.connectorId))
      panel.details(returned.connectorId, null);
  }, [returned, connectors, panel]);

  function open(action: () => void) {
    mutation.clear();
    action();
  }

  async function remove(c: Connector, index: number, trigger: HTMLElement) {
    const yes = await confirm(
      {
        title: `Remove the connector ${c.name} from the registry?`,
        confirmLabel: `Remove ${c.name}`,
      },
      trigger,
    );
    if (!yes) return;
    const done = await mutation.run(
      () => removeConnector(c.id),
      (r) => r.message,
    );
    if (done) {
      focus.removed(c.id, index);
      reload();
    }
  }

  const reprobed: ConnectorRowHandlers["onReprobed"] = (c, outcome) => {
    reload();
    setReviewRound((n) => n + 1);
    if (needsReview(outcome)) setReviewing(c);
  };
  const handlers: ConnectorRowHandlers = {
    onDetails: (c, opener) => open(() => panel.details(c.id, opener)),
    onEdit: (c, opener) => open(() => panel.edit(c.id, opener)),
    onReview: setReviewing,
    onSiteKey: (c) => setKeyFor(c.id),
    onRemove: (c, index, opener) => void remove(c, index, opener),
    onChanged: reload,
    onReprobed: reprobed,
  };

  return (
    <>
      <PageHeader
        title="Connector registry"
        description="Register remote MCP servers (Streamable HTTP over https). Addresses that are private, link-local or cloud metadata are refused. Teams enable a connector themselves; removing one that teams already enabled keeps it disabled instead of deleting it."
      />
      <PageMutationStatus error={mutation.error} notice={mutation.notice} panelOpen={panelOpen} />
      {returned !== null && connectors !== null && panelConnector?.id !== returned.connectorId ? (
        <OauthReturnNotice result={returned} name={find(returned.connectorId)?.name} />
      ) : null}
      <ListSection
        id={HEADING}
        title="Registered connectors"
        count={connectors?.length ?? null}
        addLabel={ADD}
        onAdd={(opener) => open(() => panel.create(opener))}
        addRef={panel.addRef}
      >
        <ResourceView state={state} label="connectors">
          {(list) =>
            list.length === 0 ? (
              <ListEmpty
                title="No connectors are registered."
                addLabel={ADD}
                onAdd={(opener) => open(() => panel.create(opener))}
              />
            ) : (
              <div ref={focus.container}>
                <ConnectorTable connectors={list} mutation={mutation} handlers={handlers} />
              </div>
            )
          }
        </ResourceView>
      </ListSection>
      {reviewing ? (
        <ToolReviewPanel
          key={`${reviewing.id}:${reviewRound}`}
          connector={reviewing}
          mutation={mutation}
          onChanged={reload}
          onClose={() => setReviewing(null)}
        />
      ) : null}
      {siteKeyConnector ? (
        <SiteKeyPanel
          key={siteKeyConnector.id}
          connector={siteKeyConnector}
          mutation={mutation}
          onChanged={reload}
          onClose={() => setKeyFor(null)}
        />
      ) : null}
      <EntityPanel
        open={panelOpen}
        onOpenChange={panel.onOpenChange}
        returnFocus={panel.returnFocus}
        initialFocus={view?.mode === "details" ? "title" : "field"}
        title={
          view?.mode === "create" || !panelConnector
            ? ADD
            : view?.mode === "edit"
              ? `Edit ${panelConnector.name}`
              : `Connector ${panelConnector.name}`
        }
      >
        {view?.mode === "create" ? (
          <ConnectorForm
            key="new"
            editing={null}
            mutation={mutation}
            onDone={() => {
              panel.close();
              reload();
            }}
          />
        ) : view?.mode === "edit" && panelConnector ? (
          <ConnectorForm
            key={panelConnector.id}
            editing={panelConnector}
            mutation={mutation}
            onDone={() => {
              panel.close();
              reload();
            }}
          />
        ) : view?.mode === "details" && panelConnector ? (
          <ConnectorDetails
            key={panelConnector.id}
            connector={panelConnector}
            onEdit={() => open(() => panel.edit(panelConnector.id, null))}
            returned={returned?.connectorId === panelConnector.id ? returned : null}
            onReprobed={() => {
              reload();
              setReviewRound((n) => n + 1);
            }}
          />
        ) : null}
      </EntityPanel>
      {confirmDialog}
    </>
  );
}
