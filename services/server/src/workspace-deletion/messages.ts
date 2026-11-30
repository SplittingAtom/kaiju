import type { MailMessage } from "../mail/mailer.js";
import { mailAppName } from "../mail/app-name.js";
import { oneLine } from "../mail/messages.js";

/**
 * Emails of a Workspace deletion (KOBE-790, spec delete-workspace §5.3, §5.4): plain text, names
 * and dates only, cleaned for headers (`oneLine`, `mailAppName`). The request's reason (and a
 * cancel's) goes to the admins who decide; members get the date and what they can still do.
 */

interface Common {
  readonly to: string;
  readonly appName: string;
  readonly teamName: string;
}

/** The day (UTC), as the console shows it. */
const day = (d: Date) => d.toISOString().slice(0, 10);

const ADMIN_FOOTER = (team: string) =>
  `You get this as a site admin or a Workspace admin of ${team}.`;

/** A Site admin (or the owner) asked to delete the Workspace: to Site admins and its admins. */
export function deletionRequestedMessage(
  input: Common & {
    readonly requesterName: string;
    readonly reason: string;
    readonly ownerOnly: boolean;
    readonly consoleUrl: string;
  },
): MailMessage {
  const team = oneLine(input.teamName);
  const who = oneLine(input.requesterName);
  const app = mailAppName(input.appName);
  return {
    to: input.to,
    subject: `${who} asked to delete the ${team} workspace (${app})`,
    text: [
      `${who} asked to delete the ${team} workspace on ${app}.`,
      `Reason: ${oneLine(input.reason, 500)}`,
      "",
      input.ownerOnly
        ? "Under this site's rule only the Site owner can approve it."
        : "A second site admin must approve it before anything changes.",
      "Nothing is deleted yet. Once approved, the workspace becomes read-only for 30 days, then it is deleted. Any site admin can cancel during those 30 days.",
      "",
      `Review the request in the Site console under Teams: ${input.consoleUrl}`,
      ADMIN_FOOTER(team),
    ].join("\n"),
  };
}

/** The deletion was approved: to Site admins and the Workspace's admins. */
export function deletionApprovedMessage(
  input: Common & {
    readonly approverName: string;
    readonly deleteAfter: Date;
    readonly consoleUrl: string;
  },
): MailMessage {
  const team = oneLine(input.teamName);
  const who = oneLine(input.approverName);
  const app = mailAppName(input.appName);
  const date = day(input.deleteAfter);
  return {
    to: input.to,
    subject: `The ${team} workspace will be deleted on ${date} (${app})`,
    text: [
      `${who} approved deleting the ${team} workspace on ${app}. It is read-only from now on and will be deleted on ${date}.`,
      "Its runs are being stopped, its schedules paused and its open invitations revoked. Members can still read the workspace and download their own export until then; their accounts stay active.",
      "",
      `Any site admin can cancel the deletion until ${date} in the Site console under Teams: ${input.consoleUrl}`,
      ADMIN_FOOTER(team),
    ].join("\n"),
  };
}

/** A site admin cancelled the deletion: to Site admins and the Workspace's admins. */
export function deletionCancelledMessage(
  input: Common & {
    readonly cancellerName: string;
    readonly reason: string;
    readonly consoleUrl: string;
  },
): MailMessage {
  const team = oneLine(input.teamName);
  const who = oneLine(input.cancellerName);
  const app = mailAppName(input.appName);
  return {
    to: input.to,
    subject: `The deletion of the ${team} workspace was cancelled (${app})`,
    text: [
      `${who} cancelled the deletion of the ${team} workspace on ${app}. It is active again.`,
      `Reason: ${oneLine(input.reason, 500)}`,
      "",
      "Schedules paused by the deletion resume; sandboxes start again on next use. Invitations revoked at the approval stay revoked.",
      `Site console, Teams: ${input.consoleUrl}`,
      ADMIN_FOOTER(team),
    ].join("\n"),
  };
}

/**
 * The deletion job stopped (KOBE-793, spec delete-workspace §5.6, §5.16): to Site admins (and
 * the Workspace's admins, though their memberships are usually gone by then). Once per halt.
 */
export function deletionHaltedMessage(
  input: Common & {
    readonly reason: "legal_hold" | "failed";
    readonly step: string;
    readonly consoleUrl: string;
  },
): MailMessage {
  const team = oneLine(input.teamName);
  const app = mailAppName(input.appName);
  const why =
    input.reason === "legal_hold"
      ? [
          `A legal hold now covers the ${team} workspace on ${app}, so its deletion stopped during the "${oneLine(input.step)}" step. What is left of the workspace is kept.`,
          "Once the hold is released, a person the site's approval rule allows must confirm the deletion again before it goes on.",
        ]
      : [
          `The deletion of the ${team} workspace on ${app} stopped: the "${oneLine(input.step)}" step failed 10 times in a row.`,
          "The deletion's status shows the last error. Fix the cause, then confirm the deletion again to go on.",
        ];
  return {
    to: input.to,
    subject: `The deletion of the ${team} workspace stopped (${app})`,
    text: [...why, "", `Site console, Teams: ${input.consoleUrl}`, ADMIN_FOOTER(team)].join("\n"),
  };
}

/**
 * The Workspace's namespace stayed Terminating for more than 30 minutes (KOBE-795, spec
 * delete-workspace §5.9): to Site admins, once. The job keeps waiting; it never removes
 * finalizers, so an operator has to fix what holds them.
 */
export function namespaceStuckMessage(
  input: Common & {
    readonly namespace: string;
    readonly remaining: readonly string[];
    readonly consoleUrl: string;
  },
): MailMessage {
  const team = oneLine(input.teamName);
  const app = mailAppName(input.appName);
  const left =
    input.remaining.length > 0
      ? input.remaining.map((r) => `- ${oneLine(r)}`)
      : ["- (Kubernetes reported nothing)"];
  return {
    to: input.to,
    subject: `The deletion of the ${team} workspace is waiting for Kubernetes (${app})`,
    text: [
      `The Kubernetes namespace ${oneLine(input.namespace)} of the ${team} workspace on ${app} has been terminating for more than 30 minutes. The deletion waits for it and goes on by itself once the namespace is gone.`,
      "",
      "What is left:",
      ...left,
      "",
      'Kaiju never removes finalizers itself. Ask your cluster operator to fix what holds them (see the install guide\'s troubleshooting section, "A namespace stays Terminating").',
      "",
      `Site console, Teams: ${input.consoleUrl}`,
      ADMIN_FOOTER(team),
    ].join("\n"),
  };
}

export type MemberNotice = "scheduled" | "reminder_week" | "reminder_day";

/** A member's notice (at approval, 7 days and 1 day before), the email copy of the bell notice. */
export function deletionNoticeMessage(
  input: Common & {
    readonly notice: MemberNotice;
    readonly deleteAfter: Date;
    readonly signInUrl: string;
  },
): MailMessage {
  const team = oneLine(input.teamName);
  const app = mailAppName(input.appName);
  const date = day(input.deleteAfter);
  const when = {
    scheduled: `on ${date}`,
    reminder_week: `in 7 days, on ${date}`,
    reminder_day: `tomorrow, ${date}`,
  }[input.notice];
  return {
    to: input.to,
    subject: `The ${team} workspace will be deleted ${when} (${app})`,
    text: [
      `The ${team} workspace on ${app} will be deleted ${when}. A site admin approved the deletion; it is read-only until then.`,
      "",
      "You can still read your threads, files, projects and memories there, and download your own data with Export my data before that day. After it, the workspace and everything in it are gone.",
      "Your account stays active; if this was your only workspace, you will see that you are not in any workspace yet.",
      "",
      `Sign in: ${input.signInUrl}`,
      `You get this as a member of ${team}.`,
    ].join("\n"),
  };
}

/**
 * A site admin cancelled the approved deletion (KOBE-862): the email copy of the member's bell
 * notice. No reason: that goes to the admins who decide (`deletionCancelledMessage`).
 */
export function deletionCancelledNoticeMessage(
  input: Common & { readonly signInUrl: string },
): MailMessage {
  const team = oneLine(input.teamName);
  const app = mailAppName(input.appName);
  return {
    to: input.to,
    subject: `The deletion of the ${team} workspace was cancelled; it is active again (${app})`,
    text: [
      `A site admin cancelled the deletion of the ${team} workspace on ${app}; it is active again.`,
      "",
      "You can work there as before: start threads and runs, upload files and commit. Schedules paused by the deletion resume. Invitations revoked when the deletion was approved stay revoked; ask a Workspace admin to invite people again.",
      "",
      `Sign in: ${input.signInUrl}`,
      `You get this as a member of ${team}.`,
    ].join("\n"),
  };
}
