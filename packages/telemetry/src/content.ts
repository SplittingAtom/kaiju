import type { Attributes, AttributeValue } from "@opentelemetry/api";
import type { ReadableSpan, SpanExporter, TimedEvent } from "@opentelemetry/sdk-trace";
import { isSimpleAttributeValue, type ExportResult } from "@opentelemetry/core";

/** Longest captured value; spans are not a message store. */
export const MAX_CAPTURED_CHARS = 4096;

/**
 * Attribute keys that can carry content, secrets or user-chosen text. They are exported only when
 * content capture is on, whatever a call site records (defence in depth behind
 * {@link contentAttributes}). Token counts (`gen_ai.usage.*`) and sizes are metadata and pass.
 */
const CONTENT_KEY =
  /^(gen_ai\.(prompt|completion|input|output)(\.|$)|gen_ai\.(system_instructions|tool\.(call\.)?(arguments|result)).*|url\.(query|full)|http\.(request|response)\.(header|body)(\.(?!size$).*)?|kaiju\.(message|tool\.(input|output)|content).*|db\.query\.text)$/;

export function isContentKey(key: string): boolean {
  return CONTENT_KEY.test(key);
}

/** Stands where content was removed from an exception or a status message. */
export const REDACTED = "[redacted]";

/**
 * Exception event attributes that carry the error's text (`recordException`). An error message
 * is content: a failed query's message holds its SQL parameters (emails, tokens). The type stays.
 */
const EXCEPTION_TEXT_KEYS = new Set(["exception.message", "exception.stacktrace"]);

function truncateString(value: string): string {
  return value.length > MAX_CAPTURED_CHARS ? `${value.slice(0, MAX_CAPTURED_CHARS)}…` : value;
}

function truncate(value: AttributeValue): AttributeValue {
  if (typeof value === "string") return truncateString(value);
  if (Array.isArray(value) && value.every((v) => v == null || typeof v === "string")) {
    return (value as (string | null | undefined)[]).map((v) =>
      typeof v === "string" ? truncateString(v) : v,
    );
  }
  return value;
}

/**
 * Returns a copy of the attributes fit to export: content keys dropped or truncated, and only
 * simple values (primitives and homogeneous arrays of them). SDK 3.x accepts complex span
 * attributes (objects, maps, mixed arrays; KOBE-859); dropping them keeps the 2.x guarantee that
 * no nested structure, which could carry content under a metadata key, leaves the process.
 */
export function filterAttributes(attributes: Attributes, captureContent: boolean): Attributes {
  const out: Attributes = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (value === undefined || !isSimpleAttributeValue(value)) continue;
    if (!isContentKey(key)) out[key] = value;
    else if (captureContent) out[key] = truncate(value);
  }
  return out;
}

/** Event attributes fit to export: as span attributes, and exception text redacted or truncated. */
function filterEventAttributes(attributes: Attributes, captureContent: boolean): Attributes {
  const out = filterAttributes(attributes, captureContent);
  for (const key of EXCEPTION_TEXT_KEYS) {
    const value = out[key];
    if (value === undefined) continue;
    out[key] = captureContent && typeof value === "string" ? truncateString(value) : REDACTED;
  }
  return out;
}

function filterEvents(events: readonly TimedEvent[], captureContent: boolean): TimedEvent[] {
  return events.map((event) =>
    event.attributes === undefined
      ? event
      : { ...event, attributes: filterEventAttributes(event.attributes, captureContent) },
  );
}

function filterStatus(status: ReadableSpan["status"], captureContent: boolean) {
  if (!status.message) return status;
  return {
    ...status,
    message: captureContent ? truncateString(status.message) : REDACTED,
  };
}

/**
 * Wraps an exporter so no span leaves the process with content unless capture is on: span, event
 * and link attributes are filtered, and recorded exceptions and status messages keep their type
 * only ("[redacted]" stands for the text). Libraries that trace themselves (better-auth did,
 * KOBE-859 review M1) record `err.message` there, and a failed query's message holds its
 * parameters.
 */
export class ContentGuardExporter implements SpanExporter {
  constructor(
    private readonly inner: SpanExporter,
    private captureContent: boolean,
  ) {}

  /**
   * Content capture was switched off (KOBE-643): spans still queued for this exporter leave
   * without content too. It never switches back on.
   */
  dropContent(): void {
    this.captureContent = false;
  }

  export(spans: ReadableSpan[], done: (result: ExportResult) => void): void {
    this.inner.export(
      spans.map((span) =>
        Object.create(span, {
          attributes: { value: filterAttributes(span.attributes, this.captureContent) },
          events: { value: filterEvents(span.events, this.captureContent) },
          links: {
            value: span.links.map((link) =>
              link.attributes === undefined
                ? link
                : { ...link, attributes: filterAttributes(link.attributes, this.captureContent) },
            ),
          },
          status: { value: filterStatus(span.status, this.captureContent) },
        }),
      ) as ReadableSpan[],
      done,
    );
  }

  shutdown(): Promise<void> {
    return this.inner.shutdown();
  }

  forceFlush(): Promise<void> {
    return this.inner.forceFlush?.() ?? Promise.resolve();
  }
}
