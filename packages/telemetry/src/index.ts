export { loadTelemetryConfig, parseOtelHeaders, type TelemetryConfig } from "./config.js";
export { filterAttributes, isContentKey } from "./content.js";
export {
  RELAY_SERVICE_NAME,
  initTelemetry,
  spanRelay,
  type InitOptions,
  type Telemetry,
} from "./init.js";
export {
  RELAY_QUEUE_DEFAULTS,
  SpanRelay,
  type RelayQueueOptions,
  type RelaySpan,
} from "./relay.js";
export {
  recordRunRootSpan,
  runParentContext,
  sessionAttributes,
  type RunRootSpan,
} from "./run-trace.js";
export { extractContext, injectTraceHeaders } from "./propagation.js";
export { telemetryState } from "./state.js";
export {
  SpanKind,
  SpanStatusCode,
  annotate,
  contentAttributes,
  idAttributes,
  markFailed,
  recordSpan,
  withSpan,
  type FinishedSpan,
  type SpanIds,
  type SpanOptions,
} from "./spans.js";
export { honoTracing, skipRequestTrace, type HonoTracingOptions } from "./hono.js";
export { traceNodeRequest, type RequestSpan } from "./node-http.js";
export { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
export type { Attributes, Context, Span } from "@opentelemetry/api";
export { ROOT_CONTEXT, trace } from "@opentelemetry/api";
export {
  ScoreExportError,
  createLangfuseScoreSink,
  createSwitchingScoreSink,
  langfuseScoresUrl,
  type ScoreSink,
  type ScoreSinkOptions,
  type SwitchingScoreSink,
  type TraceScore,
} from "./scores.js";
export * from "./metrics/index.js";
export {
  checkCollectorEndpoint,
  collectorAddressAllowed,
  collectorLookup,
  endpointPort,
  normalizeEndpoint,
  parseCollectorEgress,
  resolveAll,
  type CollectorEgress,
  type CollectorEndpointCheck,
  type CollectorEndpointFailure,
  type Resolve,
} from "./collector-egress.js";
export {
  createTelemetryController,
  telemetryFingerprint,
  type TelemetryController,
} from "./controller.js";
export {
  followServerTelemetry,
  REMOTE_CONFIG_PATH,
  RELAY_PATH,
  relayConfig,
  REMOTE_POLL_MS,
  remoteTelemetrySchema,
  remoteToConfig,
  startTelemetry,
  type FollowServerOptions,
  type RemoteLog,
  type RemoteTelemetry,
  type ServerTelemetryFollow,
  type StartTelemetryOptions,
  type TelemetryHandle,
} from "./remote.js";
