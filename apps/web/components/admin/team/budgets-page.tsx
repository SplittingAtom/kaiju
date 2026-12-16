"use client";

import { PencilIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { ApiError, ApiResult } from "../../../lib/api/client";
import {
  getTeamBudgets,
  removeMemberBudget,
  setMemberBudget,
  setTeamBudget,
  type BudgetAmounts,
  type BudgetAmountsInput,
  type MemberBudget,
  type Spend,
  type TeamBudgets,
} from "../../../lib/admin/api/budgets";
import { listTeamMembers, type TeamMember } from "../../../lib/admin/api/team/members";
import { formatTokens, formatUsd } from "../../../lib/admin/usage-format";
import {
  AmountFields,
  UnpricedModelsNotice,
  parseAmounts,
  useAmountTexts,
} from "../budgets/amount-fields";
import { EvalCapForm } from "./eval-cap-form";
import {
  Button,
  EntityPanel,
  Field,
  FormRow,
  IconButton,
  ListEmpty,
  ListSection,
  Notice,
  PageHeader,
  RowActions,
  Section,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  TextInput,
  eventTrigger,
  useConfirm,
  useEntityPanel,
  type EntityPanelState,
} from "../../ui/console";
import { useTeamAccess } from "../console-context";
import { ErrorNotice, PageMutationStatus } from "../error-notice";
import { ResourceView } from "../parts";
import { useMutation, useResource } from "../use-resource";

interface PageData {
  readonly budgets: TeamBudgets;
  readonly members: readonly TeamMember[];
}

async function load(teamId: string): Promise<ApiResult<PageData>> {
  const [budgets, members] = await Promise.all([getTeamBudgets(teamId), listTeamMembers(teamId)]);
  if (!budgets.ok) return budgets;
  if (!members.ok) return members;
  return { ok: true, status: 200, data: { budgets: budgets.data, members: members.data } };
}

const pct = (spent: number, limit: number) => (limit > 0 ? Math.round((spent / limit) * 100) : 100);

/** "$4.20 of $10.00 (42 %)" or "$4.20 (no budget)". */
export function spentOf(spent: number, limit: number | null): string {
  if (limit === null) return `${formatUsd(spent)} (no budget)`;
  return `${formatUsd(spent)} of ${formatUsd(limit)} (${pct(spent, limit)} %)`;
}

/** "12.3k of 50k tokens (25 %)" or "12.3k tokens (no budget)". */
export function tokensOf(spent: number, limit: number | null): string {
  if (limit === null) return `${formatTokens(spent)} tokens (no budget)`;
  return `${formatTokens(spent)} of ${formatTokens(limit)} tokens (${pct(spent, limit)} %)`;
}

/** Amber from this share of a budget, red from the next (KOBE-301). */
export const BUDGET_WARN_PERCENT = 80;
export const BUDGET_FULL_PERCENT = 100;

export type BudgetLevel = "ok" | "warn" | "full";

export function budgetLevel(percent: number | null): BudgetLevel {
  if (percent === null) return "ok";
  if (percent >= BUDGET_FULL_PERCENT) return "full";
  return percent >= BUDGET_WARN_PERCENT ? "warn" : "ok";
}

/**
 * The share of a budget used, unrounded (the colour decides on the exact share, so 79.6 % stays
 * plain while the text says 80 %), or null without a budget.
 */
export const percentOf = (spent: number, limit: number | null): number | null =>
  limit === null ? null : limit > 0 ? (spent / limit) * 100 : 100;

/** The status colours (KOBE-301, app/theme.css): amber, then red and bold. */
export const BUDGET_LEVEL_CLASS: Readonly<Record<BudgetLevel, string | undefined>> = {
  ok: undefined,
  warn: "text-status-attention",
  full: "font-semibold text-status-failed",
};

/** A definition list of label and value pairs, side by side. */
const DL = "m-0 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 [&_dd]:m-0 [&_dt]:font-medium";

/**
 * One usage line: amber from 80 % of the budget and red from 100 % (status colours, KOBE-301),
 * with an icon and the percentage in the text, so colour never says it alone.
 */
function BudgetLine({ text, percent }: { readonly text: string; readonly percent: number | null }) {
  const level = budgetLevel(percent);
  return (
    <span className={BUDGET_LEVEL_CLASS[level]} data-budget-level={level}>
      {level !== "ok" && (
        <TriangleAlertIcon aria-hidden className="me-1 inline-block size-3.5 align-[-0.125rem]" />
      )}
      {text}
      {level === "full" && " · used up"}
    </span>
  );
}

/** The site budget, in percent only. */
export function usedOf(percent: number | null): string {
  return percent === null ? "No budget" : `${percent} % used`;
}

function Usage({ amounts, spent }: { readonly amounts: BudgetAmounts; readonly spent: Spend }) {
  return (
    <>
      <TableCell>
        <BudgetLine
          text={spentOf(spent.monthUsd, amounts.monthlyUsd)}
          percent={percentOf(spent.monthUsd, amounts.monthlyUsd)}
        />
        <br />
        <BudgetLine
          text={tokensOf(spent.monthTokens, amounts.monthlyTokens)}
          percent={percentOf(spent.monthTokens, amounts.monthlyTokens)}
        />
      </TableCell>
      <TableCell>
        <BudgetLine
          text={spentOf(spent.dayUsd, amounts.dailyUsd)}
          percent={percentOf(spent.dayUsd, amounts.dailyUsd)}
        />
        <br />
        <BudgetLine
          text={tokensOf(spent.dayTokens, amounts.dailyTokens)}
          percent={percentOf(spent.dayTokens, amounts.dailyTokens)}
        />
      </TableCell>
    </>
  );
}

/**
 * Team budgets (spec D30; `/v1/team/budgets`, team admins): monthly budgets with an optional daily
 * cap, in dollars at the catalog's prices and in tokens (user decision: tokens also cap models
 * without prices), for the team, as a default for every member, and for single members; and the
 * per-user request rate. At 80 % team admins (and the member, for their own) are warned; at
 * 100 % new model calls and runs are refused and running ones stop after their current step.
 */
export function TeamBudgetsPage() {
  const access = useTeamAccess();
  const teamId = access.team.id;
  const { state, reload } = useResource(() => load(teamId));
  const mutation = useMutation();
  // Held here, not in Body: Body remounts after every save (keyed by the budgets), and the
  // panel's focus return must survive that.
  const panel = useEntityPanel<MemberBudget>();

  return (
    <>
      <PageHeader
        title="Budgets"
        description="Budgets in dollars (at the catalog's prices: models without a price cost nothing in dollars) and in tokens (input, output and cached tokens, for every model). Months and days are calendar periods in UTC. At 80 % team admins are warned; at 100 % new model calls and runs are refused, and running ones stop after their current step."
      />
      <PageMutationStatus error={mutation.error} notice={mutation.notice} panelOpen={panel.open} />
      <ResourceView state={state} label="budgets">
        {({ budgets, members }) => (
          <Body
            key={JSON.stringify([budgets.team, budgets.members, budgets.evalCap])}
            teamId={teamId}
            budgets={budgets}
            members={members}
            panel={panel}
            panelError={mutation.error}
            pending={mutation.pending}
            onOpenPanel={mutation.clear}
            run={async (change, notice) => {
              const done = await mutation.run(change, () => notice);
              if (done) reload();
              return done;
            }}
          />
        )}
      </ResourceView>
    </>
  );
}

type Run = (change: () => Promise<ApiResult<unknown>>, notice: string) => Promise<boolean>;

const SET_MEMBER_BUDGET = "Set a member budget";

const memberName = (m: MemberBudget) => m.name ?? m.email ?? m.userId;

function Body({
  teamId,
  budgets,
  members,
  panel,
  panelError,
  pending,
  onOpenPanel,
  run,
}: {
  readonly teamId: string;
  readonly budgets: TeamBudgets;
  readonly members: readonly TeamMember[];
  readonly panel: EntityPanelState<MemberBudget>;
  /** The last change's refusal, shown in the member budget panel while it is open. */
  readonly panelError: ApiError | null;
  readonly pending: boolean;
  readonly onOpenPanel: () => void;
  readonly run: Run;
}) {
  const [team, setTeam] = useAmountTexts(budgets.team);
  const [defaults, setDefaults] = useAmountTexts(budgets.team.memberDefault);
  const [rpm, setRpm] = useState(
    budgets.team.userRequestsPerMinute === null ? "" : String(budgets.team.userRequestsPerMinute),
  );
  const [invalid, setInvalid] = useState<string | null>(null);
  const siteRpm = budgets.site.userRequestsPerMinute;
  const [confirm, confirmDialog] = useConfirm();
  // A spend cap: the budget permission, as every budget on this page (never the review one).
  const canSetCap = useTeamAccess().permissions.includes("team.budgets.manage");

  async function removeBudget(m: TeamBudgets["members"][number], trigger: HTMLElement | null) {
    const yes = await confirm(
      {
        title: `Remove ${m.name ?? "this member"}'s budget?`,
        description: "The default member budget applies to them again.",
        confirmLabel: "Remove budget",
      },
      trigger,
    );
    if (yes) {
      await run(() => removeMemberBudget(teamId, m.userId), `Removed ${memberName(m)}'s budget.`);
    }
  }

  function openCreate(trigger: HTMLElement | null) {
    onOpenPanel();
    panel.create(trigger);
  }

  function openEdit(m: MemberBudget, trigger: HTMLElement | null) {
    onOpenPanel();
    panel.edit(m, trigger);
  }

  function saveTeam(e: FormEvent) {
    e.preventDefault();
    const amounts = parseAmounts(team);
    const r = rpm.trim() === "" ? null : Number(rpm);
    if (typeof amounts === "string") return setInvalid(amounts);
    if (r !== null && (!Number.isInteger(r) || r < 1 || r > siteRpm)) {
      return setInvalid(`The request rate is a whole number from 1 to ${siteRpm} (the site's).`);
    }
    setInvalid(null);
    void run(
      () => setTeamBudget(teamId, { ...amounts, user_requests_per_minute: r }),
      "The team budget was saved.",
    );
  }

  function saveDefaults(e: FormEvent) {
    e.preventDefault();
    const amounts = parseAmounts(defaults);
    if (typeof amounts === "string") return setInvalid(amounts);
    setInvalid(null);
    void run(
      () => setTeamBudget(teamId, { member_default: amounts }),
      "The default member budget was saved.",
    );
  }

  return (
    <>
      {invalid && (
        <Notice tone="error">
          <p>{invalid}</p>
        </Notice>
      )}
      <Section id="team-budget" title="Team">
        <UnpricedModelsNotice models={budgets.unpricedModels} />
        <dl className={DL}>
          <dt>This month ({budgets.period.month.slice(0, 7)}, UTC)</dt>
          <dd>
            <BudgetLine
              text={spentOf(budgets.team.spent.monthUsd, budgets.team.monthlyUsd)}
              percent={percentOf(budgets.team.spent.monthUsd, budgets.team.monthlyUsd)}
            />
            <br />
            <BudgetLine
              text={tokensOf(budgets.team.spent.monthTokens, budgets.team.monthlyTokens)}
              percent={percentOf(budgets.team.spent.monthTokens, budgets.team.monthlyTokens)}
            />
          </dd>
          <dt>Today (UTC)</dt>
          <dd>
            <BudgetLine
              text={spentOf(budgets.team.spent.dayUsd, budgets.team.dailyUsd)}
              percent={percentOf(budgets.team.spent.dayUsd, budgets.team.dailyUsd)}
            />
            <br />
            <BudgetLine
              text={tokensOf(budgets.team.spent.dayTokens, budgets.team.dailyTokens)}
              percent={percentOf(budgets.team.spent.dayTokens, budgets.team.dailyTokens)}
            />
          </dd>
          <dt>Requests per minute per member</dt>
          <dd>{budgets.effectiveRequestsPerMinute}</dd>
        </dl>
        <form onSubmit={saveTeam} aria-label="Team budget">
          <FormRow>
            <AmountFields value={team} onChange={setTeam} prefix="Team " />
            <Field label={`Requests per minute (max ${siteRpm})`}>
              <TextInput
                inputMode="numeric"
                className="w-36"
                value={rpm}
                placeholder={String(siteRpm)}
                onChange={(e) => setRpm(e.target.value)}
              />
            </Field>
            <Button type="submit" variant="primary">
              Save team budget
            </Button>
          </FormRow>
        </form>
      </Section>

      <SpendByKind budgets={budgets} />
      {budgets.evalCap && canSetCap && (
        // Keyed by the cap: after a save or a removal the form shows what the server holds.
        <EvalCapForm
          key={JSON.stringify([budgets.evalCap.usd, budgets.evalCap.tokens])}
          teamId={teamId}
          cap={budgets.evalCap}
          run={async (change, notice) => {
            await run(change, notice);
          }}
        />
      )}

      <Section
        id="default-budget"
        title="Default member budget"
        description="Applies to every member without a budget of their own, so one member cannot use up the whole team's budget. Empty means none."
      >
        <form onSubmit={saveDefaults} aria-label="Default member budget">
          <FormRow>
            <AmountFields value={defaults} onChange={setDefaults} prefix="Default " />
            <Button type="submit" variant="primary">
              Save default member budget
            </Button>
          </FormRow>
        </form>
      </Section>

      <ListSection
        id="member-budgets"
        title="Member budgets"
        count={budgets.members.length}
        description="A member's own budget replaces the default member budget for them."
        addLabel={SET_MEMBER_BUDGET}
        onAdd={openCreate}
        addRef={panel.addRef}
      >
        {budgets.members.length === 0 ? (
          <ListEmpty
            title="No member has a budget of their own."
            addLabel={SET_MEMBER_BUDGET}
            onAdd={openCreate}
          />
        ) : (
          <Table caption="Member budgets" hideCaption>
            <TableHead>
              <TableRow>
                <TableHeader>Member</TableHeader>
                <TableHeader>This month</TableHeader>
                <TableHeader>Today</TableHeader>
                <TableHeader>
                  <span className="sr-only">Actions</span>
                </TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {budgets.members.map((m) => (
                <TableRow key={m.userId}>
                  <TableRowHeader>{memberName(m)}</TableRowHeader>
                  <Usage amounts={m} spent={m.spent} />
                  <TableCell>
                    <RowActions>
                      <IconButton
                        icon={PencilIcon}
                        label={`Edit the budget of ${memberName(m)}`}
                        disabled={pending}
                        onClick={(e) => openEdit(m, e.currentTarget)}
                      />
                      <IconButton
                        icon={XIcon}
                        variant="danger"
                        label={`Remove the budget of ${memberName(m)}`}
                        disabled={pending}
                        onClick={(e) => void removeBudget(m, eventTrigger(e))}
                      />
                    </RowActions>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </ListSection>
      <EntityPanel
        open={panel.open}
        onOpenChange={panel.onOpenChange}
        returnFocus={panel.returnFocus}
        title={
          panel.view?.mode === "edit"
            ? `Budget of ${memberName(panel.view.item)}`
            : SET_MEMBER_BUDGET
        }
        description="Empty means no limit of that kind for this member; the team's budget still applies."
      >
        <MemberBudgetForm
          editing={panel.view?.mode === "edit" ? panel.view.item : null}
          members={members.filter((m) => !budgets.members.some((b) => b.userId === m.userId))}
          error={panelError}
          pending={pending}
          onSave={async (userId, amounts) => {
            if (
              await run(
                () => setMemberBudget(teamId, userId, amounts),
                "The member's budget was saved.",
              )
            ) {
              panel.close();
            }
          }}
        />
      </EntityPanel>

      <Section
        id="site-budget"
        title="Site"
        description="Set by site admins; every team's spend counts against it (shown in percent)."
      >
        <dl className={DL}>
          <dt>This month</dt>
          <dd>
            Dollars:{" "}
            <BudgetLine
              text={usedOf(budgets.site.percentUsed.monthUsd)}
              percent={budgets.site.percentUsed.monthUsd}
            />
            ; tokens:{" "}
            <BudgetLine
              text={usedOf(budgets.site.percentUsed.monthTokens)}
              percent={budgets.site.percentUsed.monthTokens}
            />
          </dd>
          <dt>Today</dt>
          <dd>
            Dollars:{" "}
            <BudgetLine
              text={usedOf(budgets.site.percentUsed.dayUsd)}
              percent={budgets.site.percentUsed.dayUsd}
            />
            ; tokens:{" "}
            <BudgetLine
              text={usedOf(budgets.site.percentUsed.dayTokens)}
              percent={budgets.site.percentUsed.dayTokens}
            />
          </dd>
        </dl>
      </Section>
      {confirmDialog}
    </>
  );
}

/**
 * A member's own budget, in the side panel (KOBE-998, LP-B): for a new one the member is chosen
 * among those without one; editing keeps the member and starts from their amounts.
 */
function MemberBudgetForm({
  editing,
  members,
  error,
  pending,
  onSave,
}: {
  readonly editing: MemberBudget | null;
  readonly members: readonly TeamMember[];
  readonly error: ApiError | null;
  readonly pending: boolean;
  readonly onSave: (userId: string, amounts: BudgetAmountsInput) => Promise<void>;
}) {
  const [amounts, setAmounts] = useAmountTexts(editing ?? undefined);
  const [who, setWho] = useState(editing?.userId ?? "");
  const [invalid, setInvalid] = useState<string | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = parseAmounts(amounts);
    if (typeof parsed === "string") return setInvalid(parsed);
    if (!who || Object.values(parsed).every((v) => v === null)) {
      return setInvalid("Choose a member and give at least one budget.");
    }
    setInvalid(null);
    void onSave(who, parsed);
  }

  return (
    <form
      onSubmit={submit}
      aria-label={editing ? `Budget of ${memberName(editing)}` : SET_MEMBER_BUDGET}
      className="flex flex-col gap-3"
    >
      {!editing && (
        <Field label="Member">
          <Select value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">Choose…</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <AmountFields value={amounts} onChange={setAmounts} prefix="Member " />
      {invalid && (
        <Notice tone="error">
          <p>{invalid}</p>
        </Notice>
      )}
      {error && <ErrorNotice error={error} />}
      <div>
        <Button type="submit" variant="primary" loading={pending}>
          Save member budget
        </Button>
      </div>
    </form>
  );
}

/** `run_usage.kind` (KOBE-234, KOBE-327): who spent. */
const KIND_LABELS: Readonly<Record<string, string>> = {
  run: "Runs",
  title: "Titles",
  followups: "Follow-ups",
  eval: "Skill evals",
  eval_judge: "Eval judge",
};

/**
 * This month's spend by kind, and the team eval cap (KOBE-327): every kind counts against the
 * budgets above; the cap counts skill evals and their judge only.
 */
function SpendByKind({ budgets }: { readonly budgets: TeamBudgets }) {
  const kinds = budgets.spentByKind ?? [];
  const cap = budgets.evalCap;
  if (kinds.length === 0 && !cap) return null;
  return (
    <Section id="spend-by-kind" title="This month by kind">
      {kinds.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Kind</TableHead>
              <TableHead>Dollars</TableHead>
              <TableHead>Tokens</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {kinds.map((k) => (
              <TableRow key={k.kind}>
                <TableRowHeader>{KIND_LABELS[k.kind] ?? k.kind}</TableRowHeader>
                <TableCell>{formatUsd(k.usd)}</TableCell>
                <TableCell>{formatTokens(k.tokens)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {cap && (
        <p className="mt-3 text-sm">
          Team eval cap:{" "}
          {cap.usd !== null
            ? spentOf(cap.monthUsd, cap.usd)
            : cap.tokens !== null
              ? tokensOf(cap.monthTokens, cap.tokens)
              : `none (${formatUsd(cap.monthUsd)} on evals this month)`}
        </p>
      )}
    </Section>
  );
}
