"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { ApiResult } from "../../lib/api/client";
import type { Project } from "../../lib/projects/api";
import { nameProblem, PROMOTE_NAME_MAX } from "../../lib/projects/promote";

const BUTTON = "rounded-md border px-2 py-0.5 text-xs";

/**
 * The dialog that asks for the name of a project or shared folder made from files that exist:
 * Promote to project…, Share with workspace… and Copy to a new shared folder…. What happens to the
 * files, and who will see them, is its description. The server's refusals (limits, quota,
 * permission) show here, and nothing has changed then. Inline like the panel's other dialogs: it
 * takes the focus, Escape cancels.
 */
export function NameDialog({
  title,
  what,
  label,
  initial,
  submitLabel,
  busyText,
  blocked,
  children,
  submit,
  onDone,
  onCancel,
}: {
  readonly title: string;
  readonly what: "project" | "shared folder";
  readonly label: string;
  readonly initial: string;
  readonly submitLabel: string;
  readonly busyText: string;
  /** Nothing can be submitted yet. */
  readonly blocked?: boolean | undefined;
  /** The description, and any field before the name. */
  readonly children: ReactNode;
  submit(name: string): Promise<ApiResult<Project>>;
  onDone(project: Project): void;
  onCancel(): void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const name = typed ?? initial;
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const issue = nameProblem(name, what);
    setProblem(issue);
    if (issue !== null) return input.current?.focus();
    setBusy(true);
    const res = await submit(name);
    setBusy(false);
    if (!res.ok) {
      setProblem(res.error.message);
      return input.current?.focus();
    }
    onDone(res.data);
  };

  return (
    <div
      role="dialog"
      aria-labelledby={`${id}-t`}
      aria-describedby={`${id}-h`}
      className="border-border mt-1 flex flex-col gap-1.5 rounded-md border p-2 text-xs"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <form className="flex flex-col gap-1.5" onSubmit={(e) => void send(e)}>
        <p id={`${id}-t`} className="m-0 font-medium">
          {title}
        </p>
        <div id={`${id}-h`} className="text-muted-foreground flex flex-col gap-1">
          {children}
        </div>
        <label htmlFor={`${id}-i`}>{label}</label>
        <input
          ref={input}
          id={`${id}-i`}
          value={name}
          maxLength={PROMOTE_NAME_MAX + 20}
          disabled={busy}
          aria-invalid={problem !== null}
          aria-describedby={problem ? `${id}-p` : undefined}
          className="border-input bg-background rounded-md border px-1.5 py-0.5 text-sm"
          onChange={(e) => setTyped(e.currentTarget.value)}
        />
        {problem && (
          <p id={`${id}-p`} role="alert" className="text-destructive m-0">
            {problem}
          </p>
        )}
        {busy && (
          <p role="status" className="text-muted-foreground m-0">
            {busyText}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className={BUTTON} onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className={BUTTON} disabled={busy || blocked === true}>
            {submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
}
