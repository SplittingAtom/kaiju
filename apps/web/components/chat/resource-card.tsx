"use client";

import { useAuiState } from "@assistant-ui/react";
import { useMemo, type ReactNode } from "react";
import {
  LIST_RESOURCE_TEMPLATES_TOOL,
  READ_RESOURCE_TOOL,
  formatResourceBytes,
  isResourceTool,
  listingOutcome,
  readOutcome,
  resourceArgs,
  resourceCardTitle,
  resourceDisplayName,
  resourceIndex,
  type IndexedPart,
  type ListedResource,
  type ResourceArgs,
  type ResourceCardTitle,
  type ResourceIndex,
} from "../../lib/chat/resource-tools";
import type { KaijuMessageMeta } from "../../lib/chat/tree";
import type { ToolPartArtifact } from "../../lib/chat/projection/types";
import { cn } from "../../lib/utils";
import styles from "./chat.module.css";

/**
 * Connector resource tool cards (KOBE-1123, RS-5; spec connector-resources §4.4, CR-8): the
 * header says "Read _name_ from _connector_" or "Listed resources of _connector_" instead of Pi's
 * tool name; the open card lists what is known about the resource and what the model got; a
 * re-read that gave other content than the read before it says so where it cannot be missed. A
 * read is a tool result, nothing more: nothing opens in the canvas, and HTML is never rendered.
 */

type Messages = readonly {
  readonly content: readonly unknown[];
  readonly metadata?: { readonly custom?: unknown };
}[];

const INDEXES = new WeakMap<Messages, ResourceIndex>();
const NO_INDEX: ResourceIndex = { listed: () => undefined, changed: () => undefined };

interface PartLike {
  readonly type?: unknown;
  readonly toolCallId?: unknown;
  readonly toolName?: unknown;
  readonly args?: unknown;
  readonly result?: unknown;
  readonly isError?: unknown;
  readonly artifact?: unknown;
  readonly timing?: { readonly completedAt?: unknown };
}

function imagesOf(artifact: unknown): readonly string[] | undefined {
  const images = (artifact as Partial<ToolPartArtifact> | undefined)?.images;
  return Array.isArray(images) ? images.map((i) => i.data) : undefined;
}

function indexedParts(messages: Messages): IndexedPart[] {
  return messages.flatMap((message) => {
    const meta = message.metadata?.custom as KaijuMessageMeta | undefined;
    const assistant = meta?.kind === "assistant" ? meta : undefined;
    return message.content.flatMap((raw): IndexedPart[] => {
      const part = raw as PartLike;
      if (part.type !== "tool-call" || typeof part.toolCallId !== "string") return [];
      const at = part.timing?.completedAt;
      const images = imagesOf(part.artifact);
      return [
        {
          toolCallId: part.toolCallId,
          toolName: typeof part.toolName === "string" ? part.toolName : "",
          args: part.args,
          result: typeof part.result === "string" ? part.result : undefined,
          isError: part.isError === true,
          partial:
            assistant === undefined ||
            assistant.live ||
            assistant.fullOutputs?.[part.toolCallId] !== undefined,
          ...(images === undefined ? {} : { images }),
          ...(typeof at === "number" ? { at } : {}),
        },
      ];
    });
  });
}

/**
 * The conversation's listings and reads, built once per change of its messages. Off (`enabled`
 * false: any other tool's card) it reads nothing, so those cards do not re-render as text streams.
 */
export function useResourceIndex(enabled: boolean): ResourceIndex {
  const messages = useAuiState((s) =>
    enabled ? s.thread.messages : null,
  ) as unknown as Messages | null;
  return useMemo(() => {
    if (messages === null) return NO_INDEX;
    const cached = INDEXES.get(messages);
    if (cached) return cached;
    const index = resourceIndex(indexedParts(messages));
    INDEXES.set(messages, index);
    return index;
  }, [messages]);
}

/** What the card shows of one resource call. */
export interface ResourceCall {
  readonly title: ResourceCardTitle;
  readonly args: ResourceArgs;
  readonly listed: ListedResource | undefined;
  readonly changed: { readonly earlierAt: number | undefined } | undefined;
}

export function useResourceCall(
  toolName: string,
  toolCallId: string,
  rawArgs: unknown,
): ResourceCall {
  const index = useResourceIndex(isResourceTool(toolName));
  const args = resourceArgs(rawArgs);
  const listed =
    toolName === READ_RESOURCE_TOOL && args.server !== undefined && args.uri !== undefined
      ? index.listed(args.server, args.uri)
      : undefined;
  const name = listed && args.uri !== undefined ? resourceDisplayName(args.uri, listed) : undefined;
  return {
    title: resourceCardTitle(toolName, args, name),
    args,
    listed,
    changed: index.changed(toolCallId),
  };
}

/** "Read Readme from docs", "Listed resources of every connector". */
export function resourceTitleText(title: ResourceCardTitle): string {
  const connector = title.connector ?? "every connector";
  return title.object === undefined
    ? `${title.verb} of ${connector}`
    : `${title.verb} ${title.object} from ${connector}`;
}

/** The header's chip and words, in place of the tool name and input. */
export function ResourceTitle({
  title,
  badgeClassName,
}: {
  readonly title: ResourceCardTitle;
  readonly badgeClassName: string;
}) {
  const connector = title.connector ?? "every connector";
  return (
    <>
      <span data-kaiju-tool-badge className={cn(badgeClassName, "font-sans")}>
        {title.verb}
      </span>
      <span className="text-foreground min-w-0 truncate text-xs">
        {title.object === undefined ? `of ${connector}` : `${title.object} from ${connector}`}
      </span>
    </>
  );
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

/** Shown outside the collapsed part: a re-read gave other content than the read before it. */
export function ResourceChangedNote({ changed }: { readonly changed: ResourceCall["changed"] }) {
  if (changed === undefined) return null;
  const when =
    changed.earlierAt === undefined ? "" : ` (read at ${timeFormat.format(changed.earlierAt)})`;
  return (
    <p className={styles.notice} role="note">
      Changed since an earlier read in this conversation{when}. The agent got what the connector has
      now.
    </p>
  );
}

function Fact({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <li>
      <span className="text-muted-foreground">{label}: </span>
      {children}
    </li>
  );
}

const FACTS = "m-0 mb-2 flex list-none flex-col gap-0.5 p-0 text-xs";
const MONO = "font-mono break-all";

function dateText(value: string): string {
  const at = Date.parse(value);
  return Number.isFinite(at)
    ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(at)
    : value;
}

function sentText(text: string | undefined, partial: boolean): ReactNode[] {
  if (text === undefined) return [];
  const outcome = readOutcome(text);
  switch (outcome.kind) {
    case "text":
      // A preview's length says nothing about what the model got.
      if (partial) return [];
      return [
        <Fact key="sent" label="Sent to the model">
          All of it ({formatResourceBytes(outcome.bytes)})
        </Fact>,
      ];
    case "truncated":
      return [
        <Fact key="sent" label="Sent to the model">
          {formatResourceBytes(outcome.sentBytes)} of about{" "}
          {formatResourceBytes(outcome.totalBytes)} ({outcome.totalLines} lines): the start and the
          end, the middle cut
        </Fact>,
        ...(outcome.savedAs === undefined
          ? []
          : [
              <Fact key="saved" label="Full text">
                Saved in the sandbox as <code className={MONO}>{outcome.savedAs}</code>
              </Fact>,
            ]),
      ];
    case "binary":
      return [
        ...(outcome.mimeType === undefined
          ? []
          : [
              <Fact key="type" label="Type">
                {outcome.mimeType}
              </Fact>,
            ]),
        <Fact key="size" label="Size">
          {outcome.size}
        </Fact>,
        <Fact key="saved" label="Sent to the model">
          {outcome.savedAs === undefined ? (
            `Not sent: Pi could not save the file (${outcome.saveError ?? "unknown error"})`
          ) : (
            <>
              Saved in the sandbox as <code className={MONO}>{outcome.savedAs}</code>
            </>
          )}
        </Fact>,
      ];
    case "image":
      return [
        <Fact key="sent" label="Sent to the model">
          As an image
        </Fact>,
      ];
    case "empty":
      return [
        <Fact key="sent" label="Sent to the model">
          Nothing: the resource is empty
        </Fact>,
      ];
  }
}

/** The open card's facts about a read and what the model got (above the usual input and output). */
export function ResourceReadDetails({
  call,
  result,
  failed,
  partial,
  images,
}: {
  readonly call: ResourceCall;
  /** The text the model got; undefined while the read runs. */
  readonly result: string | undefined;
  readonly failed: boolean;
  /** `result` is only a preview (a live run, or an output the entry list trimmed). */
  readonly partial: boolean;
  readonly images: ToolPartArtifact["images"] | undefined;
}) {
  const { args, listed, title } = call;
  return (
    <>
      <ul aria-label="About this resource" className={FACTS}>
        <Fact label="Connector">{title.connector ?? "unknown"}</Fact>
        {args.uri !== undefined && (
          <Fact label="URI">
            <code className={MONO}>{args.uri}</code>
          </Fact>
        )}
        {listed?.mimeType !== undefined && <Fact label="Type">{listed.mimeType}</Fact>}
        {listed?.size !== undefined && (
          <Fact label="Size (as listed)">{formatResourceBytes(listed.size)}</Fact>
        )}
        {listed?.lastModified !== undefined && (
          <Fact label="Last modified">{dateText(listed.lastModified)}</Fact>
        )}
        {!failed && sentText(result, partial)}
      </ul>
      {!failed &&
        images?.map((image, i) => (
          // A data: URL of a raster type only (`resultImages`): the page CSP allows data: images.
          <img
            key={i}
            src={`data:${image.mimeType};base64,${image.data}`}
            alt={`Image the model got from ${title.object ?? "the resource"}`}
            className="border-border mb-2 max-h-40 max-w-full rounded border object-contain"
          />
        ))}
    </>
  );
}

/** The open card's summary of a listing (above the usual input and output). */
export function ResourceListDetails({
  toolName,
  result,
  failed,
}: {
  readonly toolName: string;
  readonly result: string | undefined;
  readonly failed: boolean;
}) {
  const outcome = failed || result === undefined ? undefined : listingOutcome(toolName, result);
  if (outcome === undefined) return null;
  const what = toolName === LIST_RESOURCE_TEMPLATES_TOOL ? "resource template" : "resource";
  return (
    <ul aria-label="About this listing" className={FACTS}>
      <Fact label="Found">
        {outcome.count} {outcome.count === 1 ? what : `${what}s`}
        {outcome.more ? ", more available" : ""}
      </Fact>
      {outcome.names.length > 0 && <Fact label="First">{outcome.names.join(", ")}</Fact>}
      {outcome.errors.map((e) => (
        <Fact key={e.server} label={`Could not list ${e.server}`}>
          {e.error}
        </Fact>
      ))}
    </ul>
  );
}
