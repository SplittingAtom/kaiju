"use client";

import { useState } from "react";
import {
  approveConnectorSkill,
  listConnectorSkills,
  openSkillReview,
  rejectConnectorSkill,
  skillStateText,
  type ConnectorSkill,
  type ReviewFinding,
  type ScanVerdict,
  type SkillReview,
} from "../../../lib/admin/api/site/connector-skills";
import type { Connector } from "../../../lib/admin/api/site/connectors";
import { Badge, Button, Card, Checkbox, Field, Notice, Textarea } from "../../ui/console";
import { DateTime, ResourceView } from "../parts";
import { useResource, type Mutation } from "../use-resource";
import { SkillFiles } from "./connector-skill-files";

/**
 * Review of the skills a connector ships (KOBE-1018, Skills over MCP MS-C; spec §6, §9). New
 * skills and changes of approved ones wait here; a change never stops the approved version
 * serving (MS-3). Opening a review fetches the skill's files once through Kaiju's MCP proxy
 * (MS-4) and scans them: Pass approves; Caution needs each finding acknowledged; Block needs the
 * admin's reason; Not scanned yet waits for the scan. Approve and Reject name the manifest that
 * was reviewed, so a skill that changed again meanwhile is refused.
 */
const KIB = (bytes: number) => `${(bytes / 1024).toFixed(1)} KiB`;

const VERDICT_TEXT: Readonly<Record<ScanVerdict, string>> = {
  pass: "Pass",
  caution: "Caution",
  block: "Block",
};

function Verdict({ verdict }: { readonly verdict: ScanVerdict | null }) {
  if (verdict === null) return <Badge tone="attention">Not scanned yet</Badge>;
  const tone = verdict === "pass" ? "done" : verdict === "caution" ? "attention" : "failed";
  return <Badge tone={tone}>Scan: {VERDICT_TEXT[verdict]}</Badge>;
}

const show = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

function Frontmatter({ review }: { readonly review: SkillReview }) {
  const ignored = new Set(review.ignoredFields);
  return (
    <dl className="m-0 grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-3 gap-y-1 text-sm">
      {Object.entries(review.frontmatter).map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-console-muted">{k}</dt>
          <dd className="m-0 min-w-0 break-words">
            {show(v)}
            {ignored.has(k) ? (
              <span className="text-console-muted"> (ignored in Kaiju)</span>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Findings({
  findings,
  acked,
  onAck,
}: {
  readonly findings: readonly ReviewFinding[];
  readonly acked: ReadonlySet<string>;
  readonly onAck: (key: string, on: boolean) => void;
}) {
  if (findings.length === 0) return null;
  return (
    <ul aria-label="Scan findings" className="m-0 grid list-none gap-2 p-0 text-sm">
      {findings.map((f) => (
        <li key={f.key} className="grid gap-1">
          <span>
            <Badge tone={f.caution ? "attention" : "failed"}>
              {f.caution ? "Caution" : "Block"}
            </Badge>{" "}
            <code>{f.rule}</code> in <code className="break-all">{f.file}</code>
            {f.line > 0 ? ` line ${f.line}` : ""}
          </span>
          {f.excerpt ? (
            <code className="block break-all whitespace-pre-wrap text-console-muted">
              {f.excerpt}
            </code>
          ) : null}
          {f.caution ? (
            <Checkbox
              label={`I reviewed this finding (${f.rule}, ${f.file})`}
              checked={acked.has(f.key)}
              onChange={(e) => onAck(f.key, e.currentTarget.checked)}
            />
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function ReviewBody({
  connectorId,
  review,
  busy,
  onApprove,
  onReject,
  onRescan,
}: {
  readonly connectorId: string;
  readonly review: SkillReview;
  readonly busy: boolean;
  readonly onApprove: (acknowledged: readonly string[], overrideReason?: string) => void;
  readonly onReject: () => void;
  readonly onRescan: () => void;
}) {
  const [acked, setAcked] = useState<ReadonlySet<string>>(new Set());
  const [reason, setReason] = useState("");
  const r = review.review;
  if (!r) return null;
  const cautions = r.findings.filter((f) => f.caution).map((f) => f.key);
  const allAcked = cautions.every((k) => acked.has(k));
  const blocked = r.verdict === "block";
  const ready =
    r.verdict !== null && (blocked ? reason.trim() !== "" : r.verdict === "pass" || allAcked);
  const why =
    r.verdict === null
      ? "Scan it before approving."
      : blocked && reason.trim() === ""
        ? "Give your reason for overriding the Block first."
        : !ready
          ? "Acknowledge each Caution finding first."
          : undefined;
  return (
    <div className="mt-3 grid gap-3">
      <p className="m-0 flex flex-wrap items-center gap-2 text-sm">
        <Verdict verdict={r.verdict} />
        <span className="text-console-muted">
          Fetched <DateTime value={r.fetchedAt} />, {r.files.length} file
          {r.files.length === 1 ? "" : "s"}
        </span>
        {r.verdict === null ? (
          <Button size="sm" disabled={busy} onClick={onRescan}>
            Scan again
          </Button>
        ) : null}
      </p>
      <Findings
        findings={r.findings}
        acked={acked}
        onAck={(key, on) =>
          setAcked((prev) => {
            const next = new Set(prev);
            if (on) next.add(key);
            else next.delete(key);
            return next;
          })
        }
      />
      {blocked ? (
        <Field
          label="Why approve despite the Block"
          hint="Recorded with the version. Only do this after checking every Block finding."
        >
          <Textarea value={reason} rows={2} onChange={(e) => setReason(e.currentTarget.value)} />
        </Field>
      ) : null}
      <SkillFiles
        connectorId={connectorId}
        skillId={review.skill.id}
        files={r.files}
        approvedFiles={review.approvedFiles}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="primary"
          disabled={busy || !ready}
          title={why}
          onClick={() => onApprove([...acked], blocked ? reason.trim() : undefined)}
        >
          Approve<span className="sr-only"> {review.skill.displayName}</span>
        </Button>
        <Button size="sm" disabled={busy} onClick={onReject}>
          Reject<span className="sr-only"> {review.skill.displayName}</span>
        </Button>
      </div>
      {why ? <p className="m-0 text-sm text-console-muted">{why}</p> : null}
    </div>
  );
}

function SkillCard({
  connector,
  skill,
  mutation,
  onDecided,
}: {
  readonly connector: Connector;
  readonly skill: ConnectorSkill;
  readonly mutation: Mutation;
  readonly onDecided: () => void;
}) {
  const [review, setReview] = useState<SkillReview | null>(null);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const waiting = skill.waiting;

  async function open() {
    setOpening(true);
    setError(null);
    const res = await openSkillReview(connector.id, skill.id);
    setOpening(false);
    if (res.ok) setReview(res.data);
    else setError(res.error.message);
  }

  async function approve(acknowledged: readonly string[], overrideReason?: string) {
    if (!waiting) return;
    const done = await mutation.run(
      () =>
        approveConnectorSkill(connector.id, skill.id, {
          manifestHash: waiting.manifestHash,
          acknowledged,
          ...(overrideReason ? { overrideReason } : {}),
        }),
      (r) =>
        `Approved ${skill.displayName} as ${r.approved.kaijuName} v${r.approved.semver}.${r.approved.first ? " It is in the Catalog now." : ""}`,
    );
    if (done) onDecided();
  }

  async function reject() {
    if (!waiting) return;
    const done = await mutation.run(
      () => rejectConnectorSkill(connector.id, skill.id, waiting.manifestHash),
      (r) =>
        r.approvedKept
          ? `Rejected the change of ${skill.displayName}; its approved version keeps serving.`
          : `Rejected ${skill.displayName}. It is not offered again unless it changes.`,
    );
    if (done) onDecided();
  }

  return (
    <Card role="article" aria-label={skill.displayName}>
      <h4 className="m-0 mb-1 text-base font-semibold break-all">
        {skill.displayName} {skill.approved ? "(changed)" : "(new)"}
      </h4>
      <p className="m-0 text-sm">{skillStateText(skill)}</p>
      {skill.description ? <p className="my-1 text-sm">{skill.description}</p> : null}
      <p className="my-1 text-sm break-all text-console-muted">
        <code>{skill.uri}</code>
        {waiting ? ` · ${waiting.files} files, ${KIB(waiting.bytes)}` : ""}
      </p>
      {review ? (
        <>
          <p className="m-0 mt-2 text-sm">
            Kaiju name: <code>{review.kaijuName}</code>
          </p>
          <div className="mt-2">
            <Frontmatter review={review} />
          </div>
          <ReviewBody
            connectorId={connector.id}
            review={review}
            busy={mutation.pending || opening}
            onApprove={(a, why) => void approve(a, why)}
            onReject={() => void reject()}
            onRescan={() => void open()}
          />
        </>
      ) : (
        <Button size="sm" className="mt-2" disabled={opening} onClick={() => void open()}>
          {opening ? "Fetching…" : "Open review"}
          <span className="sr-only"> of {skill.displayName}</span>
        </Button>
      )}
      {error ? (
        <Notice tone="error">
          <p>{error}</p>
        </Notice>
      ) : null}
    </Card>
  );
}

export function SkillReviewSection({
  connector,
  mutation,
  onChanged,
}: {
  readonly connector: Connector;
  readonly mutation: Mutation;
  readonly onChanged: () => void;
}) {
  const { state, reload } = useResource(() => listConnectorSkills(connector.id));
  const decided = () => {
    reload();
    onChanged();
  };
  return (
    <section aria-label="Skills" className="mt-6">
      <h3 className="m-0 mb-2 text-base font-semibold">Skills</h3>
      <ResourceView state={state} label="skills">
        {(skills) => {
          const waiting = skills.filter((s) => s.waiting !== null);
          return (
            <>
              <p className="m-0 mb-3 text-sm text-console-muted">
                Skills this connector ships reach Workspaces only after you approve them. Opening a
                review fetches the skill&apos;s files once and scans them. A changed skill keeps its
                approved version until you approve the change.
              </p>
              {waiting.length === 0 ? <p>No skills are waiting for review.</p> : null}
              <div className="flex flex-col gap-3">
                {waiting.map((s) => (
                  <SkillCard
                    key={`${s.id}:${s.waiting?.manifestHash ?? ""}`}
                    connector={connector}
                    skill={s}
                    mutation={mutation}
                    onDecided={decided}
                  />
                ))}
              </div>
            </>
          );
        }}
      </ResourceView>
    </section>
  );
}
