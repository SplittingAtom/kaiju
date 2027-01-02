"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { ApiResult } from "../../lib/api/client";
import type { Project } from "../../lib/projects/api";
import { toast } from "../../lib/ui/toast";
import { nameProblem, PROMOTE_NAME_MAX } from "../../lib/projects/promote";

const BUTTON = "rounded-md border px-2 py-0.5 text-xs disabled:opacity-50";

/** Nobody sees the dialog: its rail is collapsed or its drawer closed, where it stays mounted. */
export const outOfSight = (el: HTMLElement) =>
  el.closest("[hidden]") !== null || el.checkVisibility?.() === false;

/**
 * The dialog that asks for the name of a project or shared folder made from files that exist:
 * Promote to project…, Share with workspace… and Copy to a new shared folder…. What happens to the
 * files, and who will see them, is its description. The server's refusals (limits, quota,
 * permission) show here, and nothing has changed then. Inline like the panel's other dialogs: it
 * takes the focus, Escape cancels. Once sent it can't be called back, so Cancel and Escape do nothing
 * until the answer; whoever left the dialog by another way gets the answer as a toast (KOBE-1205).
 */
export function NameDialog({
  title,
  what,
  label,
  initial,
  submitLabel,
  busyText,
  done,
  failed,
  blocked,
  children,
  submit,
  onDone,
  onAway,
  onCancel,
}: {
  readonly title: string;
  readonly what: "project" | "shared folder";
  readonly label: string;
  readonly initial: string;
  readonly submitLabel: string;
  readonly busyText: string;
  /** The toasts for a member who left the dialog meanwhile. */
  readonly done: (project: Project) => string;
  readonly failed: string;
  /** Nothing can be submitted yet. */
  readonly blocked?: boolean | undefined;
  /** The description, and any field before the name. */
  readonly children: ReactNode;
  submit(name: string): Promise<ApiResult<Project>>;
  onDone(project: Project): void;
  /** Done, but the dialog is gone: nothing may take the member's focus or page. */
  onAway?: ((project: Project) => void) | undefined;
  onCancel(): void;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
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
    if (busy || blocked === true) return;
    const issue = nameProblem(name, what);
    setProblem(issue);
    if (issue !== null) return input.current?.focus();
    // The focus stays in the dialog, whose buttons are off meanwhile.
    input.current?.focus();
    setBusy(true);
    const res = await submit(name);
    setBusy(false);
    const here = root.current;
    if (here === null || outOfSight(here)) {
      if (res.ok) toast.success(done(res.data), { duration: 8_000 });
      else toast.error(failed, { description: res.error.message });
    }
    if (here === null) {
      if (res.ok) onAway?.(res.data);
      return;
    }
    if (!res.ok) {
      setProblem(res.error.message);
      return input.current?.focus();
    }
    onDone(res.data);
  };

  return (
    <div
      ref={root}
      role="dialog"
      // A click on a switched-off button leaves the focus in here, where Escape is heard.
      tabIndex={-1}
      aria-labelledby={`${id}-t`}
      aria-describedby={`${id}-h`}
      className="border-border mt-1 flex outline-none flex-col gap-1.5 rounded-md border p-2 text-xs"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          if (!busy) onCancel();
        }
      }}
    >
      <form className="flex flex-col gap-1.5" onSubmit={(e) => void send(e)}>
        <p id={`${id}-t`} className="m-0 font-medium">
          {title}
        </p>
        <fieldset disabled={busy} className="m-0 min-w-0 border-0 p-0">
          <div id={`${id}-h`} className="text-muted-foreground flex flex-col gap-1">
            {children}
          </div>
        </fieldset>
        <label htmlFor={`${id}-i`}>{label}</label>
        <input
          ref={input}
          id={`${id}-i`}
          value={name}
          maxLength={PROMOTE_NAME_MAX + 20}
          readOnly={busy}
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
            {busyText} This can take a moment and can&apos;t be stopped.
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className={BUTTON} disabled={busy} onClick={onCancel}>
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
