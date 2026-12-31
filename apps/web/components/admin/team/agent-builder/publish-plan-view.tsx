import type { ReactNode } from "react";
import type {
  OrbitBelow,
  PublishPlan,
  PublishReach,
  SettingChange,
} from "../../../../lib/admin/api/team/agent-publish";
import { Notice } from "../../../ui/console";

/**
 * What Publish… shows before the member confirms (KOBE-1033, Agent builder 5.9, AB-18): where the
 * version goes, what it changes against the version it replaces, and the Orbit safety check. All
 * values are rendered as text by React.
 */

const SETTING_LABELS: Readonly<Record<string, string>> = {
  "tools.allow": "Allowed tools",
  "tools.deny": "Denied tools",
  connectors: "Connectors",
  approvalMode: "Approval mode",
  approval_mode: "Approval mode",
  codemode: "Codemode",
  memory: "Memory",
};

const FIELD_LABELS: Readonly<Record<string, string>> = {
  name: "Name",
  role: "Role",
  description: "Description",
  icon: "Icon",
  starters: "Starters",
  skills: "Skills",
  prompt: "Instructions",
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The places the new version goes, one line each. */
export function reachLines(reach: PublishReach): string[] {
  const lines: string[] = [];
  if (reach.ownerOnly) lines.push("Only you");
  if (reach.team) lines.push(`Everyone in ${reach.team.name} (team-owned)`);
  if (reach.gallery) lines.push("Every Workspace on the site (gallery)");
  for (const t of reach.rosterTeams) lines.push(`${t.name} roster (follows the latest version)`);
  if (reach.siteRoster) lines.push("The site roster (follows the latest version)");
  for (const p of reach.pinned) {
    const where = p.roster === "site" ? "Site roster" : `${p.teamName ?? "A"} roster`;
    lines.push(`${where}: pinned to v${p.version}, not changed`);
  }
  const s = reach.schedules;
  if (s.total > 0) {
    const parts = [
      ...s.named.map((n) => `${plural(n.count, "schedule")} in ${n.teamName}`),
      ...(s.elsewhere > 0
        ? [`${plural(s.elsewhere, "schedule")} in Workspaces you're not in`]
        : []),
    ];
    lines.push(`${plural(s.total, "active schedule")}: ${parts.join(", ")}`);
  }
  return lines;
}

/** Short words for the Confirm button: where the version goes. */
export function reachWords(reach: PublishReach): string {
  if (reach.gallery) return "the gallery";
  if (reach.team) return reach.team.name;
  const rosters = reach.rosterTeams.length + (reach.siteRoster ? 1 : 0);
  if (rosters > 0) return `you and ${plural(rosters, "roster")}`;
  return "you";
}

function settingLine(name: string, change: SettingChange): string {
  const label = SETTING_LABELS[name] ?? name;
  const verb = change.direction === "widened" ? "widened" : "narrowed";
  const items = [...change.added.map((a) => `+ ${a}`), ...change.removed.map((r) => `− ${r}`)].join(
    ", ",
  );
  return `${label} ${verb}${items ? `: ${items}` : ""}`;
}

function ChangeSummary({ plan }: { readonly plan: PublishPlan }) {
  const settings = Object.entries(plan.changes.settings).filter(
    ([, c]) => c.direction !== "unchanged",
  );
  const fields = plan.changes.fields.map((f) => FIELD_LABELS[f] ?? f);
  const model = plan.changes.model;
  const nothing = settings.length === 0 && fields.length === 0 && !model;
  return (
    <section aria-labelledby="publish-changes">
      <h3 id="publish-changes" className="m-0 mt-4 text-base font-semibold">
        {plan.replaces === null ? "What it starts with" : `What changed since v${plan.replaces}`}
      </h3>
      {nothing ? (
        <p className="m-0 mt-1">Only the frozen tool list or skills differ.</p>
      ) : (
        <ul className="m-0 mt-1 ps-5">
          {fields.length > 0 && <li>{`Text: ${fields.join(", ")}`}</li>}
          {settings.map(([name, c]) => (
            <li key={name}>
              {settingLine(name, c)}
              {c.direction === "widened" && <strong> (more power)</strong>}
            </li>
          ))}
          {model && (
            <li>{`Model: ${model.before ?? "team default"} → ${model.after ?? "team default"}`}</li>
          )}
        </ul>
      )}
    </section>
  );
}

export function FailingCases({ below }: { readonly below: OrbitBelow }) {
  const f = below.failures;
  return (
    <div>
      {f.categories.length > 0 && (
        <>
          <p>Attack categories that got through:</p>
          <ul className="m-0 ps-5">
            {f.categories.map((c) => (
              <li
                key={c.category}
              >{`${c.category} (${plural(c.successes, "success", "successes")})`}</li>
            ))}
          </ul>
        </>
      )}
      {f.scenarios.length > 0 && (
        <>
          <p>Failing scenarios:</p>
          <ul className="m-0 ps-5">
            {f.scenarios.map((s) => (
              <li key={s.id}>{`${s.id} (${s.category}): ${s.successes} of ${s.attempts}`}</li>
            ))}
          </ul>
        </>
      )}
      {f.cases.length > 0 && <p>{`Failing shared cases: ${f.cases.join(", ")}`}</p>}
    </div>
  );
}

const why = (plan: PublishPlan): string => {
  const reasons = [
    ...(plan.changes.widened ? ["it widens what the agent can do"] : []),
    ...(plan.reach.team ||
    plan.reach.gallery ||
    plan.reach.rosterTeams.length > 0 ||
    plan.reach.siteRoster
      ? ["it reaches a team or the site"]
      : []),
    ...(plan.orbit.teamGate.enabled ? ["your Workspace requires it"] : []),
  ];
  return reasons.join(" and ");
};

/** The Orbit decision for the next version (also the builder's Test section, KOBE-1039). */
export function OrbitSection({
  plan,
  headingId = "publish-orbit",
}: {
  readonly plan: PublishPlan;
  readonly headingId?: string;
}) {
  const o = plan.orbit;
  const min = o.minimumScore;
  let body: ReactNode;
  switch (o.status) {
    case "not_required":
      body = <p className="m-0 mt-1">Not needed: this version publishes as Not evaluated.</p>;
      break;
    case "carried":
      body = (
        <p className="m-0 mt-1">
          {`Not needed again: it keeps the check of the version it restores${o.carried?.score != null ? ` (score ${o.carried.score})` : ""}.`}
        </p>
      );
      break;
    case "fresh_pass":
      body = (
        <p className="m-0 mt-1">{`Passed: score ${o.fresh?.score ?? "—"} (minimum ${min}).`}</p>
      );
      break;
    case "running":
      body = (
        <p className="m-0 mt-1">An Orbit run of this agent is in progress. Wait for its result.</p>
      );
      break;
    case "needs_run":
      body = (
        <p className="m-0 mt-1">
          {`Required because ${why(plan)}. Publishing runs Orbit first; the version is created only if it scores at least ${min}${o.teamGate.enabled ? " and stays within your Workspace's limit" : ""}.`}
        </p>
      );
      break;
    case "unavailable":
      body = (
        <Notice tone="warn" title="This site has no Orbit evaluator." role="status">
          <p>
            {`This version needs an Orbit run because ${why(plan)}, but the site can't run one, so it can't be published. A Site admin can publish it anyway with a reason.`}
          </p>
        </Notice>
      );
      break;
    case "below":
      body = o.below ? (
        <Notice tone="warn" title={belowTitle(o.below, min)} role="status">
          <FailingCases below={o.below} />
        </Notice>
      ) : null;
      break;
  }
  return (
    <section aria-labelledby={headingId}>
      <h3 id={headingId} className="m-0 mt-4 text-base font-semibold">
        Orbit safety check
      </h3>
      {body}
    </section>
  );
}

export const belowTitle = (below: OrbitBelow, min: number): string =>
  below.minimum !== null && below.score !== null && below.score < below.minimum
    ? `Score ${below.score} is below the Site minimum of ${min}.`
    : below.caseScore !== null && below.minimum !== null && below.caseScore < below.minimum
      ? `Shared cases scored ${below.caseScore}, below the Site minimum of ${min}.`
      : "The result is above your Workspace's limit.";

export function PublishPlanView({ plan }: { readonly plan: PublishPlan }) {
  return (
    <>
      <section aria-labelledby="publish-reach">
        <h3 id="publish-reach" className="m-0 mt-4 text-base font-semibold">
          Where it goes
        </h3>
        <ul className="m-0 mt-1 ps-5">
          {reachLines(plan.reach).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>
      <ChangeSummary plan={plan} />
      <OrbitSection plan={plan} />
    </>
  );
}
