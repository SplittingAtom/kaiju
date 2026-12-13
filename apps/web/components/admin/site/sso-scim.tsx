"use client";

import { CheckIcon, CopyIcon, EyeOffIcon, RefreshCwIcon, XCircleIcon } from "lucide-react";
import { useState } from "react";
import {
  createScimToken,
  getScimSetup,
  revokeScimToken,
  rotateScimToken,
  type IssuedScimToken,
  type ScimToken,
  type SsoProvider,
} from "../../../lib/admin/api/site/sso";
import {
  Badge,
  IconButton,
  ListEmpty,
  ListSection,
  Notice,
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
  useUnsavedChanges,
} from "../../ui/console";
import { MutationStatus } from "../error-notice";
import { DateTime, ResourceView } from "../parts";
import { useMutation, useResource } from "../use-resource";

/** At most two live tokens per provider: the current one and its replacement. */
const MAX_LIVE = 2;

/**
 * SCIM provisioning for one provider (KOBE-631, spec sso-oidc-scim §10): the Tenant URL and the
 * provider's tokens. A new token is shown once, here, and never again; rotating adds a second token
 * while the first keeps working until it is revoked. Revoking is final. It fills the SSO page's
 * side panel (KOBE-997), which names it; the new token shows here, inside the panel.
 */
export function ScimPanel({ provider }: { readonly provider: SsoProvider }) {
  const { state, reload } = useResource(() => getScimSetup(provider.id));
  const mutation = useMutation();
  const [confirm, confirmDialog] = useConfirm();
  const [issued, setIssued] = useState<IssuedScimToken | null>(null);

  async function issue(rotating: ScimToken | null) {
    setIssued(null);
    const done = await mutation.run(
      () => (rotating ? rotateScimToken(provider.id, rotating.id) : createScimToken(provider.id)),
      (data) => {
        setIssued(data);
        return null;
      },
    );
    if (done) reload();
  }

  async function revoke(t: ScimToken, trigger: HTMLElement | null) {
    const yes = await confirm(
      {
        title: `Revoke the token ${t.prefix}…?`,
        description:
          "Provisioning with this token stops at once and it can't be turned back on. Put a newer token in the identity provider first.",
        confirmLabel: "Revoke",
      },
      trigger,
    );
    if (!yes) return;
    if (
      await mutation.run(
        () => revokeScimToken(provider.id, t.id),
        () => "Token revoked.",
      )
    ) {
      if (issued?.credential.id === t.id) setIssued(null);
      reload();
    }
  }

  return (
    <>
      <MutationStatus error={mutation.error} notice={mutation.notice} />
      {provider.enabled ? null : (
        <Notice tone="warn">Provisioning works only while this provider is turned on.</Notice>
      )}
      <ResourceView state={state} label="SCIM tokens">
        {(setup) => {
          const live = setup.tokens.filter((t) => t.revokedAt === null);
          return (
            <>
              <p className="mt-2 text-sm">
                Tenant URL: <code className="break-all">{setup.baseUrl}</code>
              </p>
              {issued ? <IssuedToken issued={issued} onHide={() => setIssued(null)} /> : null}
              <ListSection
                id={`scim-tokens-${provider.id}`}
                title="Tokens"
                level={3}
                count={setup.tokens.length}
                className="mt-4"
                {...(live.length === 0
                  ? { addLabel: "Create a token", onAdd: () => void issue(null) }
                  : {})}
                addDisabled={mutation.pending}
              >
                {setup.tokens.length === 0 ? (
                  <ListEmpty
                    title="No SCIM token yet."
                    addLabel="Create a token"
                    onAdd={() => void issue(null)}
                  />
                ) : (
                  <Table caption={`SCIM tokens of ${provider.displayName}`} hideCaption>
                    <TableHead>
                      <TableRow>
                        <TableHeader>Token</TableHeader>
                        <TableHeader>Created</TableHeader>
                        <TableHeader>Last used</TableHeader>
                        <TableHeader>Status</TableHeader>
                        <TableHeader>
                          <span className="sr-only">Actions</span>
                        </TableHeader>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {setup.tokens.map((t) => (
                        <TableRow key={t.id}>
                          <TableRowHeader>
                            <code>{t.prefix}…</code>
                          </TableRowHeader>
                          <TableCell>
                            <DateTime value={t.createdAt} compact />
                          </TableCell>
                          <TableCell>
                            {t.lastUsedAt ? <DateTime value={t.lastUsedAt} compact /> : "Never"}
                          </TableCell>
                          <TableCell>
                            {t.revokedAt ? <Badge>Revoked</Badge> : <Badge tone="done">Live</Badge>}
                          </TableCell>
                          <TableCell>
                            {t.revokedAt ? null : (
                              <RowActions>
                                {live.length < MAX_LIVE ? (
                                  <IconButton
                                    icon={RefreshCwIcon}
                                    label={`Rotate token ${t.prefix}…`}
                                    disabled={mutation.pending}
                                    onClick={() => void issue(t)}
                                  />
                                ) : null}
                                <IconButton
                                  icon={XCircleIcon}
                                  label={`Revoke token ${t.prefix}…`}
                                  variant="danger"
                                  disabled={mutation.pending}
                                  onClick={(e) => void revoke(t, eventTrigger(e))}
                                />
                              </RowActions>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </ListSection>
            </>
          );
        }}
      </ResourceView>
      {confirmDialog}
    </>
  );
}

function IssuedToken({
  issued,
  onHide,
}: {
  readonly issued: IssuedScimToken;
  readonly onHide: () => void;
}) {
  const [copied, setCopied] = useState(false);
  // Shown once: closing the panel before the token is copied (or hidden) asks first.
  useUnsavedChanges(!copied);
  async function copy() {
    try {
      await navigator.clipboard.writeText(issued.token);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <Notice
      tone="success"
      role="status"
      title="Copy the token now: Kaiju shows it only once."
      actions={
        <>
          <IconButton
            icon={copied ? CheckIcon : CopyIcon}
            label={copied ? "Copied" : "Copy the token"}
            onClick={() => void copy()}
          />
          <IconButton icon={EyeOffIcon} label="Hide the token" onClick={onHide} />
        </>
      }
    >
      <p>
        Paste it as the Secret Token in the identity provider.
        {issued.replaces
          ? " The old token keeps working until you revoke it: revoke it once provisioning uses the new one."
          : ""}
      </p>
      <code className="mt-1 block break-all" data-testid="scim-token">
        {issued.token}
      </code>
    </Notice>
  );
}
