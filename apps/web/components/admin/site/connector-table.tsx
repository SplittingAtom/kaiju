"use client";

import {
  AppWindowIcon,
  KeyRoundIcon,
  ListChecksIcon,
  PencilIcon,
  PlugIcon,
  Trash2Icon,
} from "lucide-react";
import {
  updateConnector,
  type Connector,
  type ReprobeOutcome,
} from "../../../lib/admin/api/site/connectors";
import {
  IconButton,
  RowActions,
  RowName,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
} from "../../ui/console";
import { DateTime } from "../parts";
import type { Mutation } from "../use-resource";
import { RefreshSkipped } from "./connector-refresh-skipped";
import { ReprobeButton } from "./connector-reprobe";

/**
 * What awaits approval: "2 tools, 1 app template, 1 skill and 1 resource template awaiting
 * approval", or null.
 */
export function awaitingText(c: Connector): string | null {
  const tools = c.driftedCount;
  const apps = c.templatesDriftedCount ?? 0;
  const skills = c.skillsWaitingCount ?? 0;
  const resources = c.resourceTemplatesWaitingCount ?? 0;
  const parts = [
    tools > 0 ? `${tools} tool${tools === 1 ? "" : "s"}` : null,
    apps > 0 ? `${apps} app template${apps === 1 ? "" : "s"}` : null,
    skills > 0 ? `${skills} skill${skills === 1 ? "" : "s"}` : null,
    resources > 0 ? `${resources} resource template${resources === 1 ? "" : "s"}` : null,
  ].filter((p) => p !== null);
  if (parts.length === 0) return null;
  const joined =
    parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `${joined} awaiting approval`;
}

/** Why the site-wide key needs the admin (CR-1), or null when it is set and current. */
export function siteKeyAttention(c: Connector): string | null {
  if (c.credentialSource !== "site") return null;
  if (c.siteKeyHint === null) return "not set";
  return c.siteKeyStale ? "re-enter it (the server URL changed)" : null;
}

export interface ConnectorRowHandlers {
  readonly onDetails: (c: Connector, opener: HTMLElement) => void;
  readonly onEdit: (c: Connector, opener: HTMLElement) => void;
  readonly onReview: (c: Connector) => void;
  readonly onSiteKey: (c: Connector) => void;
  readonly onRemove: (c: Connector, index: number, opener: HTMLElement) => void;
  readonly onChanged: () => void;
  readonly onReprobed: (c: Connector, outcome: ReprobeOutcome) => void;
}

/**
 * The registry list (KOBE-973, folded into KOBE-997): Name (opens the details), Tools, Active (a
 * switch, CR-2), Last updated and the row's icon actions. Review and Site key show only when they
 * apply, with an attention dot when something waits (CR-1).
 */
export function ConnectorTable({
  connectors,
  mutation,
  handlers,
}: {
  readonly connectors: readonly Connector[];
  readonly mutation: Mutation;
  readonly handlers: ConnectorRowHandlers;
}) {
  return (
    <Table caption="Registered connectors" hideCaption>
      <TableHead>
        <TableRow>
          <TableHeader>Name</TableHeader>
          <TableHeader>Tools</TableHeader>
          <TableHeader>Active</TableHeader>
          <TableHeader>Last updated</TableHeader>
          <TableHeader>
            <span className="sr-only">Actions</span>
          </TableHeader>
        </TableRow>
      </TableHead>
      <TableBody>
        {connectors.map((c, index) => (
          <ConnectorRow
            key={c.id}
            connector={c}
            index={index}
            mutation={mutation}
            handlers={handlers}
          />
        ))}
      </TableBody>
    </Table>
  );
}

function ConnectorRow({
  connector: c,
  index,
  mutation,
  handlers: h,
}: {
  readonly connector: Connector;
  readonly index: number;
  readonly mutation: Mutation;
  readonly handlers: ConnectorRowHandlers;
}) {
  async function setActive(active: boolean) {
    const done = await mutation.run(
      () => updateConnector(c.id, { status: active ? "active" : "disabled" }),
      () => (active ? `Enabled ${c.name}.` : `Disabled ${c.name}.`),
    );
    if (done) h.onChanged();
  }
  const awaiting = awaitingText(c);
  const keyAttention = siteKeyAttention(c);
  const needsAccount = c.authKind === "oauth" && c.toolCount === 0 && c.driftedCount === 0;
  return (
    <TableRow>
      <TableRowHeader>
        <span className="inline-flex items-center gap-1.5">
          {c.iconUrl ? (
            <img src={c.iconUrl} alt="" width={20} height={20} referrerPolicy="no-referrer" />
          ) : null}
          <RowName aria-haspopup="dialog" onClick={(e) => h.onDetails(c, e.currentTarget)}>
            {c.name}
          </RowName>
        </span>
      </TableRowHeader>
      <TableCell>
        {c.toolCount}
        <RefreshSkipped connector={c} />
      </TableCell>
      <TableCell>
        <Switch
          label={<span className="sr-only">{c.name} active</span>}
          checked={c.status === "active"}
          disabled={mutation.pending}
          onCheckedChange={(next) => void setActive(next)}
        />
      </TableCell>
      <TableCell>
        <DateTime value={c.updatedAt} />
      </TableCell>
      <TableCell>
        <RowActions>
          {awaiting !== null ? (
            <IconButton
              icon={ListChecksIcon}
              label={`Review tools of ${c.name}`}
              attention={awaiting}
              onClick={() => h.onReview(c)}
            />
          ) : (c.templatesCount ?? 0) > 0 ? (
            <IconButton
              icon={AppWindowIcon}
              label={`Apps of ${c.name}`}
              onClick={() => h.onReview(c)}
            />
          ) : (c.resourceTemplatesCount ?? 0) > 0 ? (
            <IconButton
              icon={ListChecksIcon}
              label={`Resource templates of ${c.name}`}
              onClick={() => h.onReview(c)}
            />
          ) : null}
          {c.credentialSource === "site" ? (
            <IconButton
              icon={KeyRoundIcon}
              label={`Site key of ${c.name}`}
              attention={keyAttention ?? undefined}
              onClick={() => h.onSiteKey(c)}
            />
          ) : null}
          {needsAccount ? (
            <IconButton
              icon={PlugIcon}
              label={`Connect your account to ${c.name}`}
              attention="no tools yet"
              aria-haspopup="dialog"
              onClick={(e) => h.onDetails(c, e.currentTarget)}
            />
          ) : null}
          <IconButton
            icon={PencilIcon}
            label={`Edit ${c.name}`}
            aria-haspopup="dialog"
            disabled={mutation.pending}
            onClick={(e) => h.onEdit(c, e.currentTarget)}
          />
          <ReprobeButton connector={c} mutation={mutation} onDone={h.onReprobed} />
          <IconButton
            icon={Trash2Icon}
            label={`Remove ${c.name}`}
            variant="danger"
            data-remove=""
            disabled={mutation.pending}
            onClick={(e) => h.onRemove(c, index, e.currentTarget)}
          />
        </RowActions>
      </TableCell>
    </TableRow>
  );
}
