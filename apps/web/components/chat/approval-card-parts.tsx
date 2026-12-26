"use client";

import type { KaijuEventPayload } from "@kaiju/protocol";
import { changeRows } from "../../lib/chat/admin-change";
import { visible } from "../../lib/security/visible";
import { cn } from "../../lib/utils";
import styles from "./chat.module.css";

type Requested = KaijuEventPayload<"approval.requested">;

const RISK_LABEL: Record<Requested["risk"], string> = {
  read: "Reads data",
  write: "Changes data",
  destructive: "Can delete or overwrite",
};

/** Anything outside printable ASCII in a tool name (lookalike letters, hidden characters). */
const NON_ASCII = /[^\x20-\x7e]/;

/**
 * A tool name as the card shows it: every character outside printable ASCII unicode-escaped, so a
 * lookalike can't pass for another tool.
 */
export function escapedToolName(tool: string): string {
  return visible(tool).replace(
    /[^\x20-\x7e]/gu,
    (ch) => `\\u${(ch.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`,
  );
}

/** Pretty JSON of the input, with invisible characters escaped (the newlines are formatting). */
export function pretty(input: unknown): string {
  try {
    return visible(JSON.stringify(input, null, 2) ?? "");
  } catch {
    return "";
  }
}

interface RememberInput {
  readonly scope: string;
  readonly path: string;
  readonly content: string;
  readonly mode: string | undefined;
}

function rememberInput(tool: string, input: unknown): RememberInput | undefined {
  if (tool !== "remember" || input === null || typeof input !== "object") return undefined;
  const { scope, path, content, mode } = input as Record<string, unknown>;
  if (typeof path !== "string" || typeof content !== "string") return undefined;
  if (scope !== "user" && scope !== "project") return undefined;
  return { scope, path, content, mode: typeof mode === "string" ? mode : undefined };
}

/**
 * The input being approved. A `remember` call (KOBE-158) shows the text exactly as it would be
 * stored: plain text only (never HTML or markdown, so no links or images), hidden characters as
 * visible escapes. Anything else is the JSON of the input.
 */
export function ApprovedInput({ tool, input }: { readonly tool: string; readonly input: unknown }) {
  const mem = rememberInput(tool, input);
  if (!mem) {
    return (
      <pre className={styles.toolPre} aria-label="Input to approve">
        {pretty(input)}
      </pre>
    );
  }
  return (
    <>
      <p>
        Saved to{" "}
        <strong>{mem.scope === "project" ? "project memory" : "your personal memory"}</strong> in{" "}
        <span className={styles.toolName}>{visible(mem.path)}</span> (
        {mem.mode === "append" ? "added to the end of the file" : "replaces the file"}):
      </p>
      <pre className={styles.toolPre} aria-label="Memory to store">
        {visible(mem.content)}
      </pre>
    </>
  );
}

/**
 * A Kaiju admin write's header (KOBE-623, spec kobe-admin-mcp §6): where it applies, the server's
 * summary built from the input (names resolved, never model text) and the change before → after.
 * The exact input is still shown in full below it.
 */
export function AdminChange({
  admin,
  input,
}: {
  readonly admin: NonNullable<Requested["admin"]>;
  readonly input: unknown;
}) {
  const rows = changeRows(input);
  return (
    <div data-kaiju-admin-change="">
      <p className={styles.who}>
        Scope: <strong>{visible(admin.scope_label)}</strong>
      </p>
      <p aria-label="Change summary">{visible(admin.summary)}</p>
      {rows.length > 0 && (
        <table aria-label="Before and after" className={styles.toolPre}>
          <thead>
            <tr>
              <th scope="col">Field</th>
              <th scope="col">Before</th>
              <th scope="col">After</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.field}>
                <th scope="row">{visible(r.field)}</th>
                <td>{visible(r.before)}</td>
                <td>{visible(r.after)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className={styles.hint}>
        Admin changes are asked every time: never remembered, never approved with others.
      </p>
    </div>
  );
}

/** The card's title: "Admin change:" for a Kaiju admin write, the tool name escaped, its risk. */
export function ApprovalTitleContent({
  requested,
  toolShown,
}: {
  readonly requested: Requested;
  readonly toolShown: string;
}) {
  return (
    <>
      {requested.admin !== undefined && <>Admin change: </>}
      Approval needed to run <span className={cn(styles.toolName, "break-all")}>
        {toolShown}
      </span>{" "}
      <span className={cn(styles.badge, "font-normal align-middle")}>
        {RISK_LABEL[requested.risk]}
      </span>
    </>
  );
}

/** Why the call needs approval, and a warning for a non-ASCII tool name (the card's description). */
export function ApprovalReasons({ requested }: { readonly requested: Requested }) {
  return (
    <>
      {NON_ASCII.test(requested.tool) && (
        <p className={cn(styles.denied, "m-0")} role="note">
          This tool name contains non-ASCII characters (shown escaped). It may imitate another
          tool&apos;s name.
        </p>
      )}
      <ul className="m-0 list-none p-0">
        {requested.reasons.map((r) => (
          <li key={`${r.stage}:${r.code}:${r.rule_id ?? ""}`}>{r.message}</li>
        ))}
      </ul>
    </>
  );
}

/**
 * The exact input, always shown and never collapsed (KOBE-1116, AC-2): compact and scrollable,
 * labelled as what runs if allowed. It is the input the server signs the approval over (its
 * stored canonical input); `visible()` shows hidden characters as escapes.
 */
export function ExactInput({
  tool,
  input,
  state,
  onRetry,
}: {
  readonly tool: string;
  readonly input: unknown;
  readonly state: "ready" | "loading" | "failed";
  onRetry(): void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1" data-kaiju-exact-input="">
      <p className={styles.who}>Runs exactly as shown if you allow it:</p>
      <div className="bg-muted/40 max-h-48 min-w-0 overflow-auto rounded-md border px-2 py-1 text-xs">
        <InputPreview tool={tool} input={input} state={state} onRetry={onRetry} />
      </div>
    </div>
  );
}

/** The exact input, or why it is not here yet (a resumed run reads it back first). */
export function InputPreview({
  tool,
  input,
  state,
  onRetry,
}: {
  readonly tool: string;
  readonly input: unknown;
  readonly state: "ready" | "loading" | "failed";
  onRetry(): void;
}) {
  if (state === "ready") return <ApprovedInput tool={tool} input={input} />;
  if (state === "loading") {
    return (
      <p className={styles.hint} role="status">
        Loading the exact input…
      </p>
    );
  }
  return (
    <p className={styles.errorText} role="alert">
      The input could not be loaded, so it can&apos;t be approved yet.{" "}
      <button type="button" onClick={onRetry}>
        Try again
      </button>
    </p>
  );
}
