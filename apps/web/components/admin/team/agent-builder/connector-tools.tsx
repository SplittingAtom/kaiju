"use client";

import { useContext, useState } from "react";
import { ALL_CONNECTORS } from "@kaiju/agent-file";
import {
  splitLines,
  type FieldErrors,
  type FormState,
} from "../../../../lib/admin/agent-builder/form-model";
import {
  allowTool,
  allowedTools,
  deniedTools,
  denyTool,
  withConnectorTools,
  withKaijuDocs,
} from "../../../../lib/admin/agent-builder/tool-lists";
import type { ApiResult } from "../../../../lib/api/client";
import type { KaijuTeamConnector, TeamConnector } from "../../../../lib/admin/api/team/connectors";
import { Button, Checkbox, FieldError, Notice, TextInput } from "../../../ui/console";
import { useResource } from "../../use-resource";
import { useBuilderSources } from "./builder-sources";
import { EditorWidthContext } from "./editor-layout";
import { fieldError } from "./field-errors";
import { PickList } from "./pick-list";

/** Pi tool names of the connectors' pinned tools (drifted ones are never offered, KOBE-102). */
function toolsOf(
  connectors: readonly TeamConnector[],
  names: readonly string[] | typeof ALL_CONNECTORS,
) {
  return connectors
    .filter((c) => names === ALL_CONNECTORS || names.includes(c.name))
    .flatMap((c) => c.tools.filter((t) => t.status === "pinned").map((t) => t.piName));
}

/** No built-in Kaiju connector where the sources offer none (gallery agents). */
const NO_KAIJU = (): Promise<ApiResult<KaijuTeamConnector>> =>
  Promise.resolve({ ok: false, error: { status: 404, code: "not_found", message: "" } });

/** The built-in Kaiju connector when it can be chosen (the site switch is not off). */
function usableKaiju(state: ReturnType<typeof useResource<KaijuTeamConnector>>["state"]) {
  if (state.status !== "ready" || state.data.mode === "off" || state.data.name === null) {
    return undefined;
  }
  return state.data as KaijuTeamConnector & { readonly name: string };
}

/**
 * The Capabilities section's connectors and tool lists (KOBE-476 AC4): pick connectors from the team's
 * enabled ones (or every one), and their pinned tools appear under Allowed; each tool moves to
 * Denied and back with a button. Saved as `connectors`, `tools.deny` and, when the agent already
 * restricts its tools, `tools.allow` (lib/admin/agent-builder/tool-lists.ts).
 *
 * The built-in Kaiju connector (KOBE-623) is offered by its name: choosing it adds Kaiju's admin
 * tools (each person still gets only what their role and the switches allow), and Kaiju's docs
 * tools, on for every agent, stay named whenever the allow list narrows anything.
 */
export function ConnectorTools({
  form,
  errors,
  readOnly,
  onChange,
}: {
  readonly form: FormState;
  readonly errors: FieldErrors;
  readonly readOnly: boolean;
  readonly onChange: (next: FormState) => void;
}) {
  const sources = useBuilderSources();
  const { state } = useResource(sources.connectors);
  const kaiju = usableKaiju(useResource(sources.kaiju ?? NO_KAIJU).state);
  const team =
    state.status === "ready" ? state.data.filter((c) => c.enabled && c.status === "active") : [];
  const chosen = splitLines(form.connectors);
  const replaced = form.connectorsAll ? chosen : [];
  const docs = kaiju?.docsTools ?? [];
  // Team connectors' pinned tools, plus Kaiju's admin tools when it is among `names`.
  const toolsFor = (names: readonly string[] | typeof ALL_CONNECTORS) => [
    ...toolsOf(team, names),
    ...(kaiju !== undefined && (names === ALL_CONNECTORS || names.includes(kaiju.name))
      ? kaiju.adminTools.map((t) => t.piName)
      : []),
  ];

  // Each chosen connector's tools are written into tools.allow one by one (AC1, AC4); a
  // connector taken away takes its tools with it.
  const setConnectors = (next: readonly string[]) => {
    const added = next.filter((n) => !chosen.includes(n));
    const removed = chosen.filter((n) => !next.includes(n));
    onChange(
      withKaijuDocs(
        withConnectorTools(
          { ...form, connectors: next.join("\n") },
          toolsFor(added),
          toolsFor(removed),
        ),
        docs,
      ),
    );
  };
  const setAll = (all: boolean) => {
    const every = toolsFor(ALL_CONNECTORS);
    const current = toolsFor(chosen);
    const updated = { ...form, connectorsAll: all };
    onChange(
      withKaijuDocs(
        all
          ? withConnectorTools(updated, every)
          : withConnectorTools(
              updated,
              [],
              every.filter((t) => !current.includes(t)),
            ),
        docs,
      ),
    );
  };

  return (
    <>
      <PickList
        legend="Connectors"
        hint={
          state.status === "error"
            ? "The team's connectors couldn't be loaded; add a connector by name."
            : "Connectors the team enables. Each person still connects their own account."
        }
        chosen={chosen}
        options={[
          ...(kaiju === undefined
            ? []
            : [{ value: kaiju.name, label: `${kaiju.name} (Kaiju's admin tools)` }]),
          ...team.map((c) => ({ value: c.name, label: c.name })),
        ]}
        noun="connector"
        readOnly={readOnly || form.connectorsAll}
        error={fieldError(errors.connectors)}
        allowTyped={state.status === "error"}
        onChange={setConnectors}
      />
      <Checkbox
        checked={form.connectorsAll}
        disabled={readOnly}
        onChange={(e) => setAll(e.target.checked)}
        label="Use every connector the team enables (each person still connects their own account)"
      />
      {replaced.length > 0 && (
        <Notice role="note" className="my-0">
          Every team connector replaces the connectors chosen above ({replaced.join(", ")}); they
          are not saved.
        </Notice>
      )}
      <ToolBoxes form={form} errors={errors} readOnly={readOnly} onChange={onChange} />
    </>
  );
}

function ToolBoxes({
  form,
  errors,
  readOnly,
  onChange,
}: {
  readonly form: FormState;
  readonly errors: FieldErrors;
  readonly readOnly: boolean;
  readonly onChange: (next: FormState) => void;
}) {
  const allowed = allowedTools(form);
  const denied = deniedTools(form);
  const restricted = splitLines(form.toolsAllow).length > 0;
  // Side by side at full width; stacked beside a chat (KOBE-1031, AB-12).
  const sideBySide = useContext(EditorWidthContext) === "full";
  return (
    <div className={`grid grid-cols-[minmax(0,1fr)] gap-4${sideBySide ? " md:grid-cols-2" : ""}`}>
      <ToolBox
        title="Allowed tools"
        hint={
          restricted
            ? "Connector tools: only those listed here. Built-in tools (read, bash, write…) stay available unless you list at least one of them; then only the listed ones. In Dangerous mode, tools named one by one run without asking."
            : "Choosing a connector lists its tools here. While this list is empty, nothing is narrowed."
        }
        tools={allowed}
        action="Deny"
        addLabel="Add an allowed tool or glob"
        error={fieldError(errors.toolsAllow)}
        readOnly={readOnly}
        onMove={(tool) => onChange(denyTool(form, tool))}
        onAdd={(tool) => onChange(allowTool(form, tool))}
      />
      <ToolBox
        title="Denied tools"
        hint="Tools (or globs) this agent must never use, in any approval mode."
        tools={denied}
        action="Allow"
        addLabel="Add a denied tool or glob"
        error={fieldError(errors.toolsDeny)}
        readOnly={readOnly}
        onMove={(tool) => onChange(allowTool(form, tool))}
        onAdd={(tool) => onChange(denyTool(form, tool))}
      />
    </div>
  );
}

function ToolBox({
  title,
  hint,
  tools,
  action,
  addLabel,
  error,
  readOnly,
  onMove,
  onAdd,
}: {
  readonly title: string;
  readonly hint: string;
  readonly tools: readonly string[];
  readonly action: "Allow" | "Deny";
  readonly addLabel: string;
  readonly error: string | undefined;
  readonly readOnly: boolean;
  readonly onMove: (tool: string) => void;
  readonly onAdd: (tool: string) => void;
}) {
  const [typed, setTyped] = useState("");
  const errorId = `${title.replace(/\s/g, "-").toLowerCase()}-error`;
  const add = () => {
    if (typed.trim() !== "") onAdd(typed.trim());
    setTyped("");
  };
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-2">
      <h3 className="m-0 text-base font-medium">{title}</h3>
      <p className="m-0 text-sm text-console-muted">{hint}</p>
      {tools.length === 0 ? (
        <p className="m-0 text-sm text-console-muted">None.</p>
      ) : (
        <ul
          aria-label={title}
          className="m-0 flex max-h-64 list-none flex-col gap-1 overflow-y-auto rounded border border-solid border-console-border p-1"
        >
          {tools.map((tool) => (
            <li key={tool} className="flex items-center justify-between gap-2 px-1 text-sm">
              <code className="min-w-0 break-all">{tool}</code>
              {!readOnly && (
                <Button size="sm" aria-label={`${action} ${tool}`} onClick={() => onMove(tool)}>
                  {action === "Deny" ? "Deny →" : "← Allow"}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-2">
          <TextInput
            type="text"
            aria-label={addLabel}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                add();
              }
            }}
          />
          <Button onClick={add}>Add</Button>
        </div>
      )}
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </section>
  );
}
