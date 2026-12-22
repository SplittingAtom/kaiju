"use client";

import { useRef, useState } from "react";
import {
  listSiteConnectorPrompts,
  pendingDefinition,
  reviewSiteConnectorPrompt,
  type ConnectorPromptReview,
  type PromptDefinition,
  type PromptState,
} from "../../../lib/admin/api/site/connector-prompts";
import { promptDefinitionText } from "../../../lib/admin/prompt-definition-text";
import { Badge, Button, Section, SidePanel } from "../../ui/console";
import { ResourceView } from "../parts";
import { useResource } from "../use-resource";
import { SourceDiff } from "./source-diff";

/**
 * A connector's prompts in its Site details (KOBE-988, MCP-6): each prompt the server lists, with
 * its definition (title, description, fields) and state. A new or changed prompt waits for a Site
 * admin: Approve lets Workspace admins offer it as a slash command; Reject keeps it offered
 * nowhere. A changed prompt that was approved is held (offered nowhere) until approved again;
 * View diff shows it against the approved definition (KOBE-1043).
 */
const STATE: Readonly<
  Record<PromptState, { label: string; tone: "done" | "attention" | "neutral" }>
> = {
  approved: { label: "Approved", tone: "done" },
  proposed: { label: "Awaiting review", tone: "attention" },
  drifted: { label: "Changed, awaiting review", tone: "attention" },
  rejected: { label: "Rejected", tone: "neutral" },
};

const SKIPPED: Readonly<Record<string, string>> = {
  auth_required: "The server asked for credentials, so its prompts were not checked.",
  proxy_outdated: "The MCP proxy is older than this server: prompts were not checked.",
};

function Definition({ d }: { readonly d: PromptDefinition }) {
  return (
    <div className="grid gap-1 text-sm">
      {d.description ? <p className="m-0">{d.description}</p> : null}
      {d.arguments.length > 0 ? (
        <ul className="m-0 grid gap-0.5 ps-5">
          {d.arguments.map((a) => (
            <li key={a.name}>
              <code>{a.name}</code>
              {a.required ? " (required)" : " (optional)"}
              {a.description ? `: ${a.description}` : ""}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-console-muted m-0">No fields.</p>
      )}
    </div>
  );
}

function PromptRow({
  connectorId,
  prompt: p,
  onChanged,
}: {
  readonly connectorId: string;
  readonly prompt: ConnectorPromptReview;
  readonly onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [viewing, setViewing] = useState(false);
  const diffButton = useRef<HTMLButtonElement | null>(null);
  const pending = pendingDefinition(p);
  const shown = pending?.definition ?? p.definition;
  const state = STATE[p.state];
  const title = shown?.title ?? p.name;
  // Only a changed prompt has an approved definition to compare with; a new one has none.
  const approved = p.state === "drifted" ? p.definition : null;

  async function review(decision: "approve" | "reject") {
    if (!pending) return;
    setBusy(true);
    setNote(null);
    const res = await reviewSiteConnectorPrompt(connectorId, {
      name: p.name,
      hash: pending.hash,
      decision,
    });
    setBusy(false);
    if (res.ok) onChanged();
    else setNote(res.error.message);
  }

  return (
    <li aria-label={p.name} className="grid gap-1 border-b pb-2 last:border-b-0">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">{title}</span>
        <code className="text-console-muted">{p.name}</code>
        <Badge tone={state.tone}>{state.label}</Badge>
      </div>
      {shown ? <Definition d={shown} /> : null}
      {pending ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => void review("approve")}
          >
            Approve<span className="sr-only"> {p.name}</span>
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void review("reject")}>
            Reject<span className="sr-only"> {p.name}</span>
          </Button>
          {approved ? (
            <Button
              size="sm"
              ref={diffButton}
              aria-label={`View diff ${p.name}`}
              onClick={() => setViewing(true)}
            >
              View diff
            </Button>
          ) : null}
        </div>
      ) : null}
      {pending && approved ? (
        <SidePanel
          open={viewing}
          onOpenChange={setViewing}
          title={`Changes to ${p.name}`}
          returnFocus={() => diffButton.current}
        >
          <p className="m-0 text-sm text-console-muted">
            Removed lines (-) are the approved definition, added lines (+) what the server offers
            now.
          </p>
          <SourceDiff
            uri={p.name}
            approved={promptDefinitionText(approved)}
            live={promptDefinitionText(pending.definition)}
          />
          <div className="mt-3 flex gap-2">
            {(["approve", "reject"] as const).map((decision) => (
              <Button
                key={decision}
                variant={decision === "approve" ? "primary" : "secondary"}
                disabled={busy}
                onClick={() => {
                  setViewing(false);
                  void review(decision);
                }}
              >
                {decision === "approve" ? "Approve" : "Reject"}
                <span className="sr-only"> {p.name}</span>
              </Button>
            ))}
          </div>
        </SidePanel>
      ) : null}
      {note ? (
        <p role="alert" className="text-console-danger m-0 text-sm">
          {note}
        </p>
      ) : null}
    </li>
  );
}

export function ConnectorPromptsSection({
  connectorId,
  connectorName,
}: {
  readonly connectorId: string;
  readonly connectorName: string;
}) {
  const { state, reload } = useResource(() => listSiteConnectorPrompts(connectorId));
  return (
    <Section level={3} title={`Prompts of ${connectorName}`} className="mt-4">
      <p className="text-console-muted m-0 mb-2 text-sm">
        Approved prompts can be offered as slash commands in Workspaces whose admins turn them on.
        Members see the text before sending it; agents never call prompts.
      </p>
      <ResourceView state={state} label="prompts">
        {(data) => (
          <>
            {data.skipped ? (
              <p className="m-0 mb-2 text-sm">
                {SKIPPED[data.skipped] ?? `Prompts were not checked last time (${data.skipped}).`}
              </p>
            ) : null}
            {data.prompts.length === 0 ? (
              <p className="m-0 text-sm">This connector lists no prompts.</p>
            ) : (
              <ul className="m-0 grid list-none gap-2 p-0">
                {data.prompts.map((p) => (
                  <PromptRow key={p.name} connectorId={connectorId} prompt={p} onChanged={reload} />
                ))}
              </ul>
            )}
          </>
        )}
      </ResourceView>
    </Section>
  );
}
