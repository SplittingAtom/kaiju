"use client";

import { useState, type FormEvent } from "react";
import {
  AUTH_LABELS,
  CREDENTIAL_LABELS,
  NAME_PATTERN,
  createConnector,
  updateConnector,
  type Connector,
  type ConnectorAuthKind,
  type ConnectorInput,
  type CredentialSource,
} from "../../../lib/admin/api/site/connectors";
import { Button, Field, Select, TextInput } from "../../ui/console";
import { ErrorNotice } from "../error-notice";
import type { Mutation } from "../use-resource";

const NAME_HINT = "Use lowercase letters and digits joined by - or _ (up to 64 characters).";
const EMPTY: ConnectorInput = {
  name: "",
  url: "",
  iconUrl: null,
  authKind: "none",
  credentialSource: "member",
};

/**
 * Register a connector, or edit one (KOBE-997, LP-1: in the list's side panel). Addresses that
 * are private, link-local or cloud metadata are refused by the server; its refusal shows here.
 */
export function ConnectorForm({
  editing,
  mutation,
  onDone,
}: {
  readonly editing: Connector | null;
  readonly mutation: Mutation;
  readonly onDone: () => void;
}) {
  const initial: ConnectorInput = editing
    ? {
        name: editing.name,
        url: editing.url,
        iconUrl: editing.iconUrl,
        authKind: editing.authKind,
        credentialSource: editing.credentialSource,
      }
    : EMPTY;
  const [name, setName] = useState(initial.name);
  const [url, setUrl] = useState(initial.url);
  const [iconUrl, setIconUrl] = useState(initial.iconUrl ?? "");
  const [authKind, setAuthKind] = useState<ConnectorAuthKind>(initial.authKind);
  const [source, setSource] = useState<CredentialSource>(initial.credentialSource);
  const [problem, setProblem] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const next: ConnectorInput = {
      name: name.trim(),
      url: url.trim(),
      iconUrl: iconUrl.trim() === "" ? null : iconUrl.trim(),
      authKind,
      // A site-wide key is for API-key connectors only (KOBE-303).
      credentialSource: authKind === "api_key" ? source : "member",
    };
    if (!NAME_PATTERN.test(next.name) || next.name.length > 64) {
      setProblem(NAME_HINT);
      return;
    }
    setProblem(null);
    const done = await mutation.run(
      () => (editing ? updateConnector(editing.id, changes(editing, next)) : createConnector(next)),
      () => (editing ? `Saved ${next.name}.` : `Registered ${next.name}.`),
    );
    if (done) onDone();
  }

  return (
    <form
      onSubmit={onSubmit}
      aria-label={editing ? `Edit ${editing.name}` : "Register a connector"}
      className="flex flex-col gap-3"
    >
      <Field label="Name" error={problem}>
        <TextInput
          required
          maxLength={64}
          spellCheck={false}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <Field label="Server URL">
        <TextInput
          required
          type="url"
          maxLength={2048}
          spellCheck={false}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
      </Field>
      <Field label="Icon URL (optional)">
        <TextInput
          type="url"
          maxLength={2048}
          spellCheck={false}
          value={iconUrl}
          onChange={(e) => setIconUrl(e.target.value)}
        />
      </Field>
      <Field label="Authentication">
        <Select value={authKind} onChange={(e) => setAuthKind(e.target.value as ConnectorAuthKind)}>
          {(Object.keys(AUTH_LABELS) as ConnectorAuthKind[]).map((k) => (
            <option key={k} value={k}>
              {AUTH_LABELS[k]}
            </option>
          ))}
        </Select>
      </Field>
      {authKind === "api_key" ? (
        <Field label="Whose key">
          <Select value={source} onChange={(e) => setSource(e.target.value as CredentialSource)}>
            {(Object.keys(CREDENTIAL_LABELS) as CredentialSource[]).map((k) => (
              <option key={k} value={k}>
                {CREDENTIAL_LABELS[k]}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      {mutation.error && <ErrorNotice error={mutation.error} />}
      <div>
        <Button type="submit" variant="primary" loading={mutation.pending}>
          {editing ? "Save changes" : "Register connector"}
        </Button>
      </div>
    </form>
  );
}

/** Only the fields that differ, so an edit never re-sends (and re-validates) the URL needlessly. */
function changes(current: Connector, next: ConnectorInput): Partial<ConnectorInput> {
  return {
    ...(next.name !== current.name ? { name: next.name } : {}),
    ...(next.url !== current.url ? { url: next.url } : {}),
    ...(next.iconUrl !== current.iconUrl ? { iconUrl: next.iconUrl } : {}),
    ...(next.authKind !== current.authKind ? { authKind: next.authKind } : {}),
    ...(next.credentialSource !== current.credentialSource
      ? { credentialSource: next.credentialSource }
      : {}),
  };
}
