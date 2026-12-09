"use client";

import { useEffect, useState } from "react";
import { ITEM_QUERY_MAX, type MemoryItemsApi } from "../../../../lib/memory/items-api";
import type {
  RelatedSiteItem,
  SiteProposal,
  SiteProposalChecks,
} from "../../../../lib/memory/site-proposals-admin-api";
import { visible } from "../../../../lib/security/visible";
import { Button, Field, Select, Textarea, TextInput } from "../../../ui/console";
import { StatementDiff } from "../../../memory/review/statement-diff";

export interface MergeChoice {
  readonly itemId: string;
  readonly version: number;
  readonly statement: string;
}

const short = (s: string) => {
  const v = visible(s);
  return v.length > 90 ? `${v.slice(0, 89)}…` : v;
};

/**
 * Merge into existing (KOBE-405): pick the Site memory (similar ones first, then the Site's
 * newest 100 active memories, or a server-side search over all of them, KOBE-667; Policy only for
 * Site admins, the store's rule), see the diff of its saved wording against the new one, and edit
 * the new wording. The merge is that memory's next version.
 */
export function MergePanel({
  proposal,
  checks,
  itemsApi,
  canSetPolicy,
  busy,
  onMerge,
  onCancel,
}: {
  readonly proposal: SiteProposal;
  readonly checks: SiteProposalChecks;
  readonly itemsApi: Pick<MemoryItemsApi, "list">;
  readonly canSetPolicy: boolean;
  readonly busy: boolean;
  readonly onMerge: (choice: MergeChoice) => void;
  readonly onCancel: () => void;
}) {
  const allowed = (r: { readonly policy?: boolean }) => canSetPolicy || !r.policy;
  const similar = [...checks.nearDuplicates, ...(canSetPolicy ? checks.policyConflicts : [])];
  const [others, setOthers] = useState<readonly RelatedSiteItem[]>([]);
  const [more, setMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [targetId, setTargetId] = useState("");
  const [statement, setStatement] = useState(proposal.statement);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    const list = itemsApi.list(
      query === ""
        ? { scope: "site", status: "active" }
        : { scope: "site", status: "active", q: query },
    );
    void list.then((res) => {
      if (!current) return;
      if (!res.ok) {
        setOthers([]);
        setMore(false);
        setLoadError(`Only the similar memories are listed: ${res.error.message}`);
        return;
      }
      setLoadError(null);
      setMore(res.data.nextCursor !== null);
      setOthers(
        res.data.items.map((i) => ({
          id: i.id,
          version: i.version,
          statement: i.statement,
          policy: i.policy,
        })),
      );
    });
    return () => {
      current = false;
    };
  }, [itemsApi, query]);

  const similarIds = new Set(similar.map((s) => s.id));
  const rest = others.filter((o) => !similarIds.has(o.id) && allowed(o));
  const target = [...similar, ...rest].find((r) => r.id === targetId) ?? null;

  function submit() {
    if (target === null) {
      setError("Choose the Site memory to merge into.");
      return;
    }
    if (statement.trim() === "") {
      setError("The merged wording can't be empty.");
      return;
    }
    setError(null);
    onMerge({ itemId: target.id, version: target.version, statement: statement.trim() });
  }

  const restLabel = query === "" ? "Newest Site memories" : `Matching “${query}”`;

  return (
    <div role="group" aria-label="Merge into existing" className="flex flex-col gap-3">
      <form
        role="search"
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(draft.trim().slice(0, ITEM_QUERY_MAX));
        }}
      >
        <Field
          label="Search Site memories"
          hint="Finds any active Site memory by its words, not only the newest 100."
          className="min-w-0 flex-1"
        >
          <TextInput
            type="search"
            value={draft}
            maxLength={ITEM_QUERY_MAX}
            onChange={(e) => setDraft(e.target.value)}
          />
        </Field>
        <Button type="submit">Search</Button>
        {query !== "" && (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setDraft("");
              setQuery("");
            }}
          >
            Clear search
          </Button>
        )}
      </form>
      {more && (
        <p className="m-0 text-sm text-console-muted">
          {query === ""
            ? "Listing the newest 100 Site memories: search to find an older one."
            : "Listing the newest 100 matches: add words to narrow the search."}
        </p>
      )}
      {query !== "" && rest.length === 0 && loadError === null && (
        <p className="m-0 text-sm text-console-muted">No other Site memory matches.</p>
      )}
      <Field
        label="Site memory"
        hint="Its next version gets the wording below; earlier versions are kept."
        required
      >
        <Select value={targetId} onChange={(e) => setTargetId(e.target.value)}>
          <option value="">Choose a Site memory</option>
          {similar.length > 0 && (
            <optgroup label="Similar">
              {similar.map((r) => (
                <option key={r.id} value={r.id}>
                  {short(r.statement)}
                </option>
              ))}
            </optgroup>
          )}
          {rest.length > 0 && (
            <optgroup label={restLabel}>
              {rest.map((r) => (
                <option key={r.id} value={r.id}>
                  {short(r.statement)}
                </option>
              ))}
            </optgroup>
          )}
        </Select>
      </Field>
      {loadError && <p className="m-0 text-sm text-console-muted">{loadError}</p>}
      <Field label="Merged wording" hint="The proposal's statement; edit it to combine the two.">
        <Textarea
          value={statement}
          rows={3}
          onChange={(e) => setStatement(e.target.value)}
          className="w-full"
        />
      </Field>
      {target && (
        <div>
          <p className="m-0 text-sm font-semibold">
            Saved wording against the merged wording (struck words go, underlined words come in)
          </p>
          <StatementDiff before={target.statement} after={statement} />
        </div>
      )}
      {error && (
        <p role="alert" className="m-0 text-sm text-status-failed">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" disabled={busy} onClick={submit}>
          Merge
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
