import { mailAppName } from "./app-name.js";
import type { MailMessage } from "./mailer.js";
import { oneLine } from "./messages.js";

/** The agents roster kinds that are emailed (KOBE-1146, spec agents-roster §6.4). */
export type RosterEmailKind =
  | "agent.roster.proposal_received"
  | "agent.roster.proposal_approved"
  | "agent.roster.proposal_declined";

/**
 * A roster proposal's email (KOBE-1146): to the roster's admins when someone proposes an agent,
 * and to the proposer when an admin approved or declined it. Names only (the agent, who acted,
 * the Workspace) and a link to the Agents page: never the agent's definition or a decline note
 * (the note is shown on the Agents page).
 */
export function rosterProposalMessage(input: {
  readonly appName: string;
  readonly to: string;
  readonly kind: RosterEmailKind;
  readonly roster: "team" | "site";
  readonly agentName: string;
  readonly actorName: string;
  /** The Workspace whose roster it is (team), or where the notice was filed (site). */
  readonly teamName: string;
  readonly publicUrl: string;
}): MailMessage {
  const app = mailAppName(input.appName);
  const agent = oneLine(input.agentName);
  const actor = oneLine(input.actorName);
  const where =
    input.roster === "team"
      ? `the ${oneLine(input.teamName)} Workspace's roster`
      : "the Site roster";
  const link = `${input.publicUrl}/agents?tab=${input.roster === "team" ? "team" : "site"}`;
  switch (input.kind) {
    case "agent.roster.proposal_received":
      return {
        to: input.to,
        subject: `Agent proposal: ${agent} for ${where}`,
        text: [
          `${actor} proposed the agent ${agent} for ${where} on ${app}.`,
          "Approve or decline it from its row on the Agents page; until then nobody can start it there.",
          "",
          `Review proposals: ${link}`,
        ].join("\n"),
      };
    case "agent.roster.proposal_approved":
      return {
        to: input.to,
        subject: `Approved: ${agent} is on ${where}`,
        text: [
          `${actor} approved your proposal: the agent ${agent} is now on ${where} on ${app}.`,
          "",
          `Open the Agents page: ${link}`,
        ].join("\n"),
      };
    case "agent.roster.proposal_declined":
      return {
        to: input.to,
        subject: `Declined: ${agent} for ${where}`,
        text: [
          `${actor} declined your proposal of the agent ${agent} for ${where} on ${app}.`,
          "If they left a note, the Reach column of your agent's row on the Personal tab shows it.",
          "",
          `Open the Agents page: ${input.publicUrl}/agents?tab=personal`,
        ].join("\n"),
      };
  }
}
