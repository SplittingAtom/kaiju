"use client";

import { ExternalLinkIcon, MessageSquareMoreIcon } from "lucide-react";
import { useContext, useId, useState, type FormEvent, type ReactNode } from "react";
import type { ElicitationAction, ElicitationContent, KaijuEventPayload } from "@kaiju/protocol";
import type { ApiError } from "../../lib/api/client";
import type { ChatApi } from "../../lib/chat/api";
import {
  formContent,
  initialValues,
  outcomeText,
  safeHttpsUrl,
  type FormValues,
} from "../../lib/chat/elicitation";
import type { ToolActivity, ToolElicitation } from "../../lib/chat/live";
import { visible } from "../../lib/security/visible";
import { cn } from "../../lib/utils";
import { toneClass } from "../ui/status";
import { ElicitationForm } from "./elicitation-form";
import { ChatSessionContext, useKaijuExtras } from "./kaiju-runtime";
import chat from "./chat.module.css";
import styles from "./elicitation.module.css";

type Requested = KaijuEventPayload<"elicitation.requested">;
type Api = Pick<ChatApi, "answerElicitation">;

/** Answers after which the request can no longer be answered (the card stops asking). */
const CLOSED_CODES = new Set(["already_answered", "expired", "run_not_active", "not_found"]);

function timeOf(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/** Why the card stopped asking before an answer arrived on the stream, if it did. */
function stoppedText(expired: boolean, runEnded: boolean): string | undefined {
  if (expired) return "This request expired: no answer within the time limit.";
  if (runEnded) return "The run ended before this request was answered.";
  return undefined;
}

function Title({ ids, requested }: { readonly ids: string; readonly requested: Requested }) {
  const connector = visible(requested.connector);
  return (
    <p id={`${ids}-title`} className={chat.approvalTitle}>
      <MessageSquareMoreIcon
        aria-hidden
        className={cn(chat.approvalIcon, toneClass("attention"))}
      />
      <strong>{connector}</strong>{" "}
      {requested.mode === "url" ? "asks you to open a page" : "asks for your input"}
    </p>
  );
}

/**
 * The connector's page, like a link in a message (markdown.tsx): a new tab with no opener and no
 * referrer; Kaiju adds nothing to the URL and never opens it itself.
 */
function PageLink({ href, children }: { readonly href: string; readonly children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
      {children}
    </a>
  );
}

/** URL mode (EL-5): the full domain and a plain link; Kaiju never opens it or passes the session. */
function UrlTarget({ requested }: { readonly requested: Requested }) {
  const href = safeHttpsUrl(requested.url);
  if (href === undefined) {
    return (
      <p className={chat.denied} role="note">
        The link is not a secure https address, so Kaiju does not offer it.
      </p>
    );
  }
  return (
    <>
      <p className={chat.who}>The page is on</p>
      <p className={styles.domain} aria-label="Page domain">
        {visible(requested.url_domain ?? new URL(href).hostname)}
      </p>
      <PageLink href={href}>
        <ExternalLinkIcon aria-hidden className="me-1 inline size-4 align-[-0.125rem]" />
        Open in a new tab
      </PageLink>
      <p className={chat.hint}>Come back here when you are done.</p>
    </>
  );
}

interface AskProps {
  readonly ids: string;
  readonly requested: Requested;
  readonly api: Api | undefined;
}

/** The form (or confirm-only / URL request) and Accept / Decline / Cancel. */
function Ask({ ids, requested, api }: AskProps) {
  const fields = requested.mode === "form" ? (requested.fields ?? []) : [];
  const [values, setValues] = useState<FormValues>(() => initialValues(fields));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [sent, setSent] = useState<ElicitationAction | null>(null);
  const [closed, setClosed] = useState(false);
  const urlOk = requested.mode !== "url" || safeHttpsUrl(requested.url) !== undefined;

  const fail = (error: ApiError) => {
    setProblem(error.message);
    if (CLOSED_CODES.has(error.code)) setClosed(true);
  };
  const answer = async (action: ElicitationAction) => {
    if (!api) return;
    let content: ElicitationContent | undefined;
    if (action === "accept" && fields.length > 0) {
      const built = formContent(fields, values);
      if (!built.ok) {
        setProblem(built.message);
        return;
      }
      content = built.content;
    }
    setBusy(true);
    setProblem(null);
    const res = await api.answerElicitation(requested.elicitation_id, {
      action,
      ...(content === undefined ? {} : { content }),
    });
    setBusy(false);
    if (res.ok) setSent(action);
    else fail(res.error);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void answer("accept");
  };

  if (sent !== null) {
    return (
      <p className={chat.notice} role="status">
        {sent === "accept" ? "Answer sent." : sent === "decline" ? "Declined." : "Cancelled."}{" "}
        Waiting for the connector…
      </p>
    );
  }
  return (
    <form onSubmit={submit} noValidate aria-labelledby={`${ids}-title`}>
      {fields.length > 0 && (
        <ElicitationForm
          ids={ids}
          fields={fields}
          values={values}
          disabled={busy || closed}
          onChange={(name, value) => setValues((v) => ({ ...v, [name]: value }))}
        />
      )}
      {problem !== null && (
        <p className={chat.errorText} role="alert">
          {problem}
        </p>
      )}
      {!closed && (
        <div className={styles.actions}>
          <button type="submit" disabled={busy || !api || !urlOk}>
            {requested.mode === "url" ? "I finished" : "Accept"}
          </button>
          <button type="button" onClick={() => void answer("decline")} disabled={busy || !api}>
            Decline
          </button>
          <button type="button" onClick={() => void answer("cancel")} disabled={busy || !api}>
            Cancel
          </button>
          <span className={chat.hint}>Expires at {timeOf(requested.expires_at)}</span>
        </div>
      )}
    </form>
  );
}

/**
 * A connector's request for the member's input during a tool call (KOBE-986, MCP elicitation):
 * the connector's name and message as plain text, then its form, a confirm-only question or a
 * page to open (URL mode), with Accept / Decline / Cancel for the thread's owner. A request Kaiju
 * or a rule answered without a card is a one-line notice.
 */
export function ElicitationCard({
  item,
  api,
  readOnly = false,
  runEnded = false,
  now = () => Date.now(),
}: {
  readonly item: ToolElicitation;
  readonly api: Api | undefined;
  /** The viewer reads a thread shared with them: the run's member answers, not them. */
  readonly readOnly?: boolean;
  readonly runEnded?: boolean;
  readonly now?: () => number;
}) {
  const ids = useId();
  const { requested, resolved } = item;
  if (requested === undefined) {
    if (resolved === undefined) return null;
    const accepted = resolved.action === "accept";
    return (
      <p className={accepted ? chat.notice : chat.denied} role="note">
        {outcomeText(resolved, readOnly)}
      </p>
    );
  }
  const stopped =
    resolved === undefined
      ? stoppedText(Date.parse(requested.expires_at) <= now(), runEnded)
      : undefined;
  return (
    <section
      className={`${chat.approval} kaiju-panel`}
      role="group"
      aria-labelledby={`${ids}-title`}
      data-kaiju-elicitation={resolved === undefined && stopped === undefined ? "pending" : "done"}
    >
      <Title ids={ids} requested={requested} />
      {requested.message !== "" && (
        <p className={styles.message} aria-label="Connector's message">
          {visible(requested.message)}
        </p>
      )}
      {requested.mode === "url" && resolved === undefined && <UrlTarget requested={requested} />}
      {resolved !== undefined ? (
        <p className={chat.notice} role="note">
          {outcomeText(resolved, readOnly)}
        </p>
      ) : stopped !== undefined ? (
        <p className={chat.denied} role="note">
          {stopped}
        </p>
      ) : readOnly ? (
        <p className={chat.hint}>Waiting for the conversation&apos;s owner to answer.</p>
      ) : (
        <Ask ids={ids} requested={requested} api={api} />
      )}
    </section>
  );
}

/** Every input request of a tool call, in order (the tool card's slot). */
export function ElicitationSlot({ tool }: { readonly tool: ToolActivity }) {
  const session = useContext(ChatSessionContext);
  const extras = useKaijuExtras();
  const readOnly = extras?.state.summary?.readOnly === true;
  const runEnded = extras?.state.live?.terminal !== undefined;
  const list = tool.elicitations ?? [];
  if (list.length === 0) return null;
  return (
    <>
      {list.map((item) => (
        <ElicitationCard
          key={item.elicitationId}
          item={item}
          api={session?.api}
          readOnly={readOnly}
          runEnded={runEnded}
        />
      ))}
    </>
  );
}

/** A request still waits for the member (the tool card says "Waiting for your input"). */
export function waitsForInput(tool: ToolActivity): boolean {
  return (tool.elicitations ?? []).some(
    (e) => e.requested !== undefined && e.resolved === undefined,
  );
}
