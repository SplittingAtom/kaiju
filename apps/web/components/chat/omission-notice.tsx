import type { KaijuEventPayload } from "@kaiju/protocol";
import styles from "./chat.module.css";

type Item = KaijuEventPayload<"context.omitted">["items"][number];

const KIND_LABEL: Readonly<Record<Item["kind"], string>> = {
  skill: "Skill",
  connector: "Connector",
  model: "Model",
};

const REASON_TEXT: Readonly<Record<Item["reason"], string>> = {
  agent_exclusive: "this agent uses only its own skills",
  team_disabled: "your team turned off personal skills",
  blocklisted: "it is blocked by your site",
  shadowed_by_agent: "the agent has its own skill with this name",
  not_team_enabled: "it is not enabled for your team",
  not_user_connected: "you have not connected it yet",
  no_team_default: "your team has no default model",
  not_approved: "it is not available or approved in this team",
  suspended: "a scanner update flagged it and it waits for review",
  skill_limit: "this run already has the most skills one run can load",
  not_installed: "your team has not installed it from the catalog",
  revoked: "its version was revoked; ask your team admin to choose a version",
  shadowed: "a team skill with this name loads instead",
  unavailable: "its files are not available on this server yet",
};

const FALLBACK_REASON_TEXT = "it was left out of this run";

/** One sentence for an omitted item, e.g. "Connector github: you have not connected it yet". */
export function omissionText(item: Item): string {
  return `${KIND_LABEL[item.kind]} ${item.name}: ${(REASON_TEXT as Readonly<Record<string, string | undefined>>)[item.reason] ?? FALLBACK_REASON_TEXT}`;
}

/**
 * KOBE-77: what the run-start resolver left out of this run (an agent's connector that is not
 * connected or enabled, a blocked or shadowed skill), so a missing capability is never silent.
 * Names are the agent's own or the member's own items; the server never sends another team's.
 * Each item shows once per conversation (KOBE-1044): items marked `repeated` are not listed.
 */
export function OmissionNotice({
  payload,
}: {
  readonly payload: KaijuEventPayload<"context.omitted">;
}) {
  // KOBE-1044 (OM-1): only what is new to this conversation, or left out for a new reason; the
  // server marks the rest `repeated` against the whole thread, not just the loaded pages.
  const items = payload.items.filter((item) => item.repeated !== true);
  if (items.length === 0) return null;
  return (
    <div className={styles.notice} role="note">
      <p>Some of the agent&apos;s tools were left out of this run:</p>
      <ul className="text-muted-foreground list-disc pl-5">
        {items.map((item) => (
          <li key={`${item.kind}:${item.name}:${item.reason}`}>{omissionText(item)}</li>
        ))}
      </ul>
    </div>
  );
}
