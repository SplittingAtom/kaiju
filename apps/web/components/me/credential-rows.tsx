"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { KEY_HINT, KEY_PATTERN } from "../../lib/admin/api/team/connector-grants";
import type { ApiResult } from "../../lib/api/client";
import { DateTime } from "../admin/parts";
import type { Mutation } from "../admin/use-resource";
import {
  Badge,
  Button,
  Field,
  FormRow,
  TextInput,
  eventTrigger,
  useConfirm,
  useEntityPanelControls,
  type ConfirmOptions,
} from "../ui/console";
import { oauthStateOf, startSignIn, type OauthState } from "./oauth-sign-in";

/**
 * The two kinds of credential row on My connectors, used for a Workspace credential
 * (`/v1/connector-grants`) and for a Site credential ("For all Workspaces", KOBE-934): an API key
 * form (sent once, never shown again: only a masked hint comes back) and an OAuth sign-in.
 */

/** A button's visible words and the words only a screen reader hears (which row, which connector). */
export interface Label {
  readonly text: string;
  readonly sr: string;
}

function Labelled({ label }: { readonly label: Label }) {
  return (
    <>
      {label.text}
      <span className="sr-only">{label.sr}</span>
    </>
  );
}

export interface StoredCredential {
  readonly hint: string;
  readonly updatedAt: string;
}

export function KeyForm({
  current,
  texts,
  save,
  remove,
  mutation,
  onChanged,
}: {
  readonly current: StoredCredential | null;
  readonly texts: {
    readonly empty: string;
    readonly field: string;
    /** The form's accessible name. */
    readonly form: string;
    readonly add: Label;
    readonly replace: Label;
    readonly remove: Label;
    readonly saved: (replaced: boolean) => string;
    readonly removed: string;
    readonly confirm: ConfirmOptions;
  };
  readonly save: (key: string) => Promise<ApiResult<unknown>>;
  readonly remove: () => Promise<ApiResult<unknown>>;
  readonly mutation: Mutation;
  readonly onChanged: () => void;
}) {
  const [key, setKey] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  // In My connectors' side panel: a sent key is gone from the field, so it is nothing to discard.
  const { markSaved } = useEntityPanelControls();
  const [confirm, confirmDialog] = useConfirm();
  const input = useRef<HTMLInputElement>(null);
  // The Remove button goes with the key: once the list shows it gone, focus moves to the field.
  const removed = useRef(false);
  useEffect(() => {
    if (removed.current && current === null) {
      removed.current = false;
      input.current?.focus();
    }
  }, [current]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    if (!KEY_PATTERN.test(key)) {
      setProblem(KEY_HINT);
      return;
    }
    setProblem(null);
    const replaced = current !== null;
    const done = await mutation.run(
      () => save(key),
      () => texts.saved(replaced),
    );
    // The field is emptied whatever the outcome: the key is never kept on the page.
    setKey("");
    markSaved(form);
    if (done) onChanged();
  }

  async function drop(trigger: HTMLElement | null) {
    if (!(await confirm(texts.confirm, trigger))) return;
    const done = await mutation.run(remove, () => texts.removed);
    if (done) {
      removed.current = true;
      onChanged();
    }
  }

  return (
    <>
      <p className="m-0 text-sm text-console-muted">
        {current ? (
          <>
            Key ending {current.hint} (updated <DateTime value={current.updatedAt} />)
          </>
        ) : (
          texts.empty
        )}
      </p>
      <form onSubmit={submit} aria-label={texts.form}>
        <FormRow className="mb-0">
          <Field label={texts.field} error={problem}>
            <TextInput
              ref={input}
              type="password"
              autoComplete="off"
              spellCheck={false}
              maxLength={2048}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
          </Field>
          <Button type="submit" variant="primary" disabled={mutation.pending}>
            <Labelled label={current ? texts.replace : texts.add} />
          </Button>
          {current ? (
            <Button
              variant="danger"
              disabled={mutation.pending}
              onClick={(e) => void drop(eventTrigger(e))}
            >
              <Labelled label={texts.remove} />
            </Button>
          ) : null}
        </FormRow>
      </form>
      {confirmDialog}
    </>
  );
}

export interface OauthCredential {
  readonly kind?: "api_key" | "oauth";
  readonly expiresAt?: string | null;
  readonly refreshable?: boolean;
  readonly moreAccess?: boolean;
  readonly createdAt: string;
}

/** Shown under a working sign-in that a tool call found short of permissions (KOBE-1014). */
export const MORE_ACCESS_TEXT =
  "A tool needed permissions this sign-in does not have. Sign in again to grant them.";

export function OauthRow({
  credential,
  texts,
  start,
  remove,
  mutation,
  onChanged,
}: {
  readonly credential: OauthCredential | null;
  readonly texts: {
    readonly state: Readonly<Record<OauthState, string>>;
    readonly notConnected: string;
    readonly expired: string;
    readonly since: string;
    readonly connect: Label;
    readonly reconnect: Label;
    readonly remove: Label;
    readonly removed: string;
    readonly confirm: ConfirmOptions;
  };
  readonly start: () => Promise<ApiResult<string>>;
  readonly remove: () => Promise<ApiResult<unknown>>;
  readonly mutation: Mutation;
  readonly onChanged: () => void;
}) {
  const [confirm, confirmDialog] = useConfirm();
  const state = oauthStateOf(credential);

  async function drop(trigger: HTMLElement | null) {
    if (!(await confirm(texts.confirm, trigger))) return;
    const done = await mutation.run(remove, () => texts.removed);
    if (done) onChanged();
  }

  let detail: ReactNode = null;
  if (state === "not_connected") detail = <span>{texts.notConnected}</span>;
  else if (state === "expired") detail = <span>{texts.expired}</span>;
  else if (credential?.moreAccess === true) detail = <span>{MORE_ACCESS_TEXT}</span>;
  else if (credential) {
    detail = (
      <span>
        {texts.since} <DateTime value={credential.createdAt} />
      </span>
    );
  }

  return (
    <>
      <p className="m-0 flex flex-wrap items-center gap-2 text-sm text-console-muted">
        <Badge
          tone={state === "connected" ? "done" : state === "expired" ? "attention" : "neutral"}
        >
          {texts.state[state]}
        </Badge>
        {detail}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          variant="primary"
          disabled={mutation.pending}
          onClick={() => void startSignIn(mutation, start)}
        >
          <Labelled label={state === "not_connected" ? texts.connect : texts.reconnect} />
        </Button>
        {state === "not_connected" ? null : (
          <Button
            variant="danger"
            disabled={mutation.pending}
            onClick={(e) => void drop(eventTrigger(e))}
          >
            <Labelled label={texts.remove} />
          </Button>
        )}
      </div>
      {confirmDialog}
    </>
  );
}
