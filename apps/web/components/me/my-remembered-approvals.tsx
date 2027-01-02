"use client";

import { useState } from "react";
import { REMEMBER_SCOPE_LABELS } from "@kaiju/protocol";
import type { ApiResult } from "../../lib/api/client";
import {
  listMyRulesEverywhere,
  revokeMyRuleIn,
  revokeMyRulesIn,
  type MyRule,
} from "../../lib/admin/api/remember";
import { MutationStatus } from "../admin/error-notice";
import { ResourceView } from "../admin/parts";
import { RuleCells } from "../admin/remembered-rules";
import { coversText } from "../admin/rule-covers";
import { useFocusAfterRemoval } from "../admin/use-focus-after-removal";
import { useMutation, useResource } from "../admin/use-resource";
import {
  Button,
  EmptyState,
  Field,
  Select,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  eventTrigger,
  useConfirm,
} from "../ui/console";
import { approvalsCount, groupMyRules, type RuleGroup } from "./my-rule-groups";

const ALL = "all";
const COLUMNS = 8;

/**
 * Revokes each Workspace's rules in its own request, one Workspace after another, going on past
 * a Workspace that refuses (left, being deleted). Answers one line per Workspace: "Revoked 5 in
 * Team1; Travel: <why>. Nothing revoked." A lone Workspace's refusal is the error itself.
 */
async function revokeGroups(
  groups: readonly RuleGroup[],
  done: "Revoked" | "Removed",
): Promise<ApiResult<string>> {
  const revoked: string[] = [];
  const refused: string[] = [];
  for (const g of groups) {
    const res = await revokeMyRulesIn(
      g.teamId,
      g.rules.map((r) => r.id),
    );
    if (!res.ok && groups.length === 1) return res;
    if (res.ok) revoked.push(`${done} ${res.data} in ${g.teamName}`);
    else {
      const why = res.error.message.replace(/\.$/, "");
      refused.push(`${g.teamName}: ${why}. Nothing ${done.toLowerCase()}`);
    }
  }
  const parts = [...revoked, ...refused];
  return { ok: true, status: 200, data: `${parts.join("; ")}.` };
}

/**
 * My Approvals across Workspaces (KOBE-1005): the member's remembered approvals from every
 * Workspace they belong to, grouped by Workspace (the current one first, then A-Z; by tool
 * within, MA-1) with a Workspace filter. Ones that no longer apply are hidden behind a toggle
 * (MA-2); each Workspace group has "Revoke all in <Workspace>" (MA-3). Every change acts in the
 * row's own Workspace, whichever is active; the server re-checks membership.
 */
export function MyRememberedApprovals({
  currentTeamId,
  headingId,
  empty,
}: {
  readonly currentTeamId: string;
  /** The section heading focus returns to when the last row goes. */
  readonly headingId: string;
  readonly empty: string;
}) {
  const { state, reload } = useResource(listMyRulesEverywhere);
  const mutation = useMutation();
  const [confirm, confirmDialog] = useConfirm();
  const [filter, setFilter] = useState(ALL);
  const [showStale, setShowStale] = useState(false);
  const focus = useFocusAfterRemoval(
    state.status === "ready" ? state.data.map((r) => r.id) : null,
    headingId,
  );

  async function onRevoke(rule: MyRule, index: number, trigger: HTMLElement | null) {
    const verb = rule.applies ? "Revoke" : "Remove";
    const yes = await confirm(
      {
        title: `${verb} the remembered approval for ${rule.toolGlob}${coversText(rule.covers)} in ${rule.teamName}?`,
        description: rule.applies
          ? "Kaiju asks again the next time this tool needs approval."
          : "It no longer applies; this removes it from the list.",
        confirmLabel: verb,
      },
      trigger,
    );
    if (!yes) return;
    const done = await mutation.run(
      () => revokeMyRuleIn(rule.teamId, rule.id),
      () =>
        `${rule.applies ? "Revoked" : "Removed"}: ${rule.toolGlob} (${REMEMBER_SCOPE_LABELS[rule.rememberScope]}) in ${rule.teamName}.`,
    );
    if (done) {
      focus.removed(rule.id, index);
      reload();
    }
  }

  async function onRevokeAll(group: RuleGroup, index: number, trigger: HTMLElement | null) {
    const n = group.rules.length;
    const yes = await confirm(
      {
        title: `Revoke all ${approvalsCount(n)} in ${group.teamName}?`,
        description: `Kaiju asks again the next time ${n === 1 ? "this tool needs" : "these tools need"} approval in ${group.teamName}. Your other Workspaces keep theirs.`,
        confirmLabel: "Revoke all",
      },
      trigger,
    );
    if (!yes) return;
    const done = await mutation.run(
      () => revokeGroups([group], "Revoked"),
      (summary) => summary,
    );
    if (done) focus.removed(group.rules[0]?.id ?? "", index);
    reload();
  }

  async function onRemoveStale(stale: readonly RuleGroup[], trigger: HTMLElement | null) {
    const n = stale.reduce((sum, g) => sum + g.rules.length, 0);
    const yes = await confirm(
      {
        title: `Remove ${approvalsCount(n)} that no longer ${n === 1 ? "applies" : "apply"}?`,
        description: `They no longer apply, so Kaiju already ignores them. From: ${stale.map((g) => g.teamName).join(", ")}.`,
        confirmLabel: "Remove all",
      },
      trigger,
    );
    if (!yes) return;
    await mutation.run(
      () => revokeGroups(stale, "Removed"),
      (summary) => summary,
    );
    reload();
  }

  return (
    <>
      <MutationStatus error={mutation.error} notice={mutation.notice} />
      <ResourceView state={state} label="remembered approvals">
        {(rules) => {
          if (rules.length === 0) return <EmptyState title={empty} />;
          const workspaces = groupMyRules(rules, currentTeamId);
          const chosen = workspaces.some((w) => w.teamId === filter) ? filter : ALL;
          const inFilter = chosen === ALL ? rules : rules.filter((r) => r.teamId === chosen);
          const stale = groupMyRules(
            inFilter.filter((r) => !r.applies),
            currentTeamId,
          );
          const staleCount = stale.reduce((sum, g) => sum + g.rules.length, 0);
          const shown = showStale ? inFilter : inFilter.filter((r) => r.applies);
          const groups = groupMyRules(shown, currentTeamId);
          const controls = groups.flatMap((g) => [g.teamId, ...g.rules.map((r) => r.id)]);
          return (
            <>
              <div className="mb-4 flex flex-wrap items-end gap-4">
                <Field label="Workspace" className="max-w-xs">
                  <Select value={chosen} onChange={(e) => setFilter(e.target.value)}>
                    <option value={ALL}>All Workspaces</option>
                    {workspaces.map((w) => (
                      <option key={w.teamId} value={w.teamId}>
                        {w.current ? `${w.teamName} (current)` : w.teamName}
                      </option>
                    ))}
                  </Select>
                </Field>
                {staleCount > 0 && (
                  <Switch
                    label={`Show ones that no longer apply (${staleCount})`}
                    checked={showStale}
                    onCheckedChange={setShowStale}
                  />
                )}
                {showStale && staleCount > 0 && (
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={mutation.pending}
                    onClick={(e) => void onRemoveStale(stale, eventTrigger(e))}
                  >
                    Remove all that no longer apply
                  </Button>
                )}
              </div>
              {shown.length === 0 ? (
                <EmptyState title="None of your remembered approvals still applies." />
              ) : (
                <div ref={focus.container}>
                  <Table caption={`Your remembered approvals (${shown.length})`}>
                    <TableHead>
                      <TableRow>
                        <TableHeader>Workspace</TableHeader>
                        <TableHeader>Tool</TableHeader>
                        <TableHeader>Remembered for</TableHeader>
                        <TableHeader>Covers</TableHeader>
                        <TableHeader>Expires</TableHeader>
                        <TableHeader>Last used</TableHeader>
                        <TableHeader>Status</TableHeader>
                        <TableHeader>
                          <span className="sr-only">Actions</span>
                        </TableHeader>
                      </TableRow>
                    </TableHead>
                    {groups.map((g) => (
                      <WorkspaceRows
                        key={g.teamId}
                        group={g}
                        busy={mutation.pending}
                        indexOf={(id) => controls.indexOf(id)}
                        onRevoke={onRevoke}
                        onRevokeAll={onRevokeAll}
                      />
                    ))}
                  </Table>
                </div>
              )}
            </>
          );
        }}
      </ResourceView>
      {confirmDialog}
    </>
  );
}

function WorkspaceRows({
  group,
  busy,
  indexOf,
  onRevoke,
  onRevokeAll,
}: {
  readonly group: RuleGroup;
  readonly busy: boolean;
  /** A control's place among all the table's remove controls (focus after removal). */
  readonly indexOf: (id: string) => number;
  readonly onRevoke: (rule: MyRule, index: number, trigger: HTMLElement | null) => void;
  readonly onRevokeAll: (group: RuleGroup, index: number, trigger: HTMLElement | null) => void;
}) {
  const applying = group.rules.filter((r) => r.applies);
  return (
    <TableBody>
      <TableRow className="bg-console-panel">
        <TableHeader scope="rowgroup" colSpan={COLUMNS - 1}>
          {group.teamName}
          {group.current && <span className="font-normal"> (current Workspace)</span>}
        </TableHeader>
        <TableCell>
          {applying.length > 0 && (
            <Button
              size="sm"
              variant="danger"
              data-remove=""
              disabled={busy}
              onClick={(e) =>
                onRevokeAll({ ...group, rules: applying }, indexOf(group.teamId), eventTrigger(e))
              }
            >
              Revoke all in {group.teamName}
            </Button>
          )}
        </TableCell>
      </TableRow>
      {group.rules.map((r) => (
        <TableRow key={r.id}>
          <TableCell>{r.teamName}</TableCell>
          <TableRowHeader>
            <code>{r.toolGlob}</code>
          </TableRowHeader>
          <RuleCells rule={r} />
          <TableCell>
            <Button
              size="sm"
              variant="danger"
              data-remove=""
              disabled={busy}
              onClick={(e) => onRevoke(r, indexOf(r.id), eventTrigger(e))}
            >
              {r.applies ? "Revoke" : "Remove"}
              <span className="sr-only">
                {" "}
                rule for {r.toolGlob}
                {coversText(r.covers)} in {r.teamName}
              </span>
            </Button>
          </TableCell>
        </TableRow>
      ))}
    </TableBody>
  );
}
