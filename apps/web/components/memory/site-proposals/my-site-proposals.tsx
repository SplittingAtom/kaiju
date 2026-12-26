"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  createSiteProposalsApi,
  loadSiteProposals,
  SITE_LIST_GROUPS,
  type SiteListGroup,
  type SiteProposal,
  type SiteProposalsApi,
} from "../../../lib/memory/site-proposals-api";
import { Button, Notice, Section } from "../../ui/console";
import { SiteProposalCard, type SiteAction } from "./site-proposal-card";
import { useSettleReport } from "../../ui/settle-gate";

/** Every list here is the member's own, filtered on the server (KOBE-960). */
const MINE = { mine: true } as const;

const NONE: Readonly<Record<SiteListGroup, string | null>> = {
  awaiting_team: null,
  awaiting_site: null,
  closed: null,
};

const DONE: Readonly<Record<SiteAction, string>> = {
  confirmed: "Confirmed: it waits for the Site's admins and memory stewards.",
  endorsed: "Endorsed.",
  withdrawn: "Withdrawn. It won't reach the Site.",
};

/**
 * Your Site proposals (KOBE-404), on My memory: what you proposed to the Site from this
 * workspace, where each waits (a Team admin, then the Site), the Site's note when it asked for
 * changes, its reason when it said no, and Withdraw while it is open. The bell's notices about
 * your Site proposals open here (`?site_proposal=<id>`, which takes focus). Hidden when there are
 * none. The server keeps every list to the signed-in member's own (`mine`, KOBE-960), so a
 * curator's own are not buried in the Workspace's list.
 */
export function MySiteProposals({
  teamId,
  focusId,
  api: givenApi,
}: {
  readonly teamId: string;
  readonly focusId?: string | null;
  readonly api?: Pick<SiteProposalsApi, "list" | "confirm" | "endorse" | "withdraw">;
}) {
  const api = useMemo(() => givenApi ?? createSiteProposalsApi(teamId), [givenApi, teamId]);
  const [list, setList] = useState<readonly SiteProposal[]>([]);
  const [cursors, setCursors] = useState<Readonly<Record<SiteListGroup, string | null>>>(NONE);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  useSettleReport(loaded);

  useEffect(() => {
    let current = true;
    void loadSiteProposals(api, MINE).then((res) => {
      if (!current) return;
      setLoaded(true);
      if (res.ok) {
        setList(res.data.proposals);
        setCursors(res.data.cursors);
      }
      // A Site link that fails says so; otherwise the section stays hidden.
      else if (focusId) setError(res.error.message);
    });
    return () => {
      current = false;
    };
  }, [api, focusId]);

  const focused = useRef(false);
  useEffect(() => {
    if (!focusId || focused.current) return;
    const el = document.querySelector<HTMLElement>(
      `[data-my-site-proposal="${CSS.escape(focusId)}"]`,
    );
    if (el) {
      focused.current = true;
      el.focus();
    }
  }, [focusId, list]);

  if (list.length === 0 && error === null) return null;

  /** The next page of every list that has one (KOBE-667), appended. */
  async function showMore() {
    setLoadingMore(true);
    const groups = SITE_LIST_GROUPS.filter((g) => cursors[g] !== null);
    const answers = await Promise.all(
      groups.map((g) => api.list(g, cursors[g] ?? undefined, MINE)),
    );
    setLoadingMore(false);
    const failed = answers.find((a) => !a.ok);
    if (failed && !failed.ok) {
      setError(failed.error.message);
      return;
    }
    const nextCursors = { ...cursors };
    const added: SiteProposal[] = [];
    for (const [i, a] of answers.entries())
      if (a.ok) {
        nextCursors[groups[i] as SiteListGroup] = a.data.nextCursor ?? null;
        added.push(...a.data.proposals);
      }
    setList((l) => {
      const seen = new Set(l.map((p) => p.id));
      return [...l, ...added.filter((p) => !seen.has(p.id))];
    });
    setCursors(nextCursors);
  }

  const more = SITE_LIST_GROUPS.some((g) => cursors[g] !== null);
  return (
    <Section id="memory-my-site-proposals" title="Your Site proposals">
      <p className="m-0 mb-3 text-console-muted">
        What you proposed for every workspace to know. A Team admin confirms each one, then the
        Site&apos;s admins and memory stewards decide.
      </p>
      {error && (
        <Notice tone="error" role="alert">
          <p className="m-0">{error}</p>
        </Notice>
      )}
      <div role="status">
        {done && (
          <Notice tone="success">
            <p className="m-0">{done}</p>
          </Notice>
        )}
      </div>
      <ul aria-label="Your Site proposals" className="m-0 flex list-none flex-col gap-3 p-0">
        {list.map((p) => (
          <li key={p.id} data-my-site-proposal={p.id} tabIndex={-1}>
            <SiteProposalCard
              proposal={p}
              api={api}
              onChanged={(next, action) => {
                setList((l) => l.map((x) => (x.id === next.id ? next : x)));
                setDone(DONE[action]);
              }}
            />
          </li>
        ))}
      </ul>
      {more && (
        <Button
          size="sm"
          className="mt-3 w-fit"
          aria-label="Show more of your Site proposals"
          disabled={loadingMore}
          onClick={() => void showMore()}
        >
          Show more
        </Button>
      )}
    </Section>
  );
}
