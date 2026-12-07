"use client";

import { useState, type FormEvent } from "react";
import {
  getTracing,
  putTracing,
  testTracing,
  type TracingSetting,
  type TracingTestReport,
  type TracingUpdate,
} from "../../../lib/admin/api/site/tracing";
import { MutationStatus } from "../error-notice";
import { ResourceView } from "../parts";
import { useMutation, useResource } from "../use-resource";
import {
  Badge,
  Button,
  Checkbox,
  ChoiceGroup,
  Field,
  Notice,
  PageHeader,
  TextInput,
  Textarea,
} from "../../ui/console";

/**
 * Site console → System → Observability (KOBE-643): where Kaiju sends its traces. The Helm values
 * are the initial setting; a save here applies to the server, the proxies and the model gateway
 * within a minute, without a restart. Auth headers are write-only (sealed on the server, never
 * shown again: names only). With Helm's `telemetry.locked` the page is read-only.
 */
export function ObservabilityPage() {
  const { state, reload } = useResource(getTracing);
  return (
    <>
      <PageHeader
        title="Observability"
        description="Tracing: Kaiju's server, MCP proxy, egress proxy and model gateway send OpenTelemetry spans to one OTLP/HTTP collector (Langfuse, Tempo, Phoenix or any OpenTelemetry Collector)."
      />
      <ResourceView state={state} label="tracing setting">
        {(setting) => (
          <TracingForm key={JSON.stringify(setting)} setting={setting} onSaved={reload} />
        )}
      </ResourceView>
    </>
  );
}

function headerSummary(s: TracingSetting): string {
  const names = s.headers.names.join(", ");
  switch (s.headers.source) {
    case "none":
      return "No auth headers are set.";
    case "helm":
      return `Auth headers from the Helm Secret (telemetry.headersSecret): ${names}.`;
    case "site":
      return `Auth headers set here: ${names}. Their values are never shown.`;
  }
}

function TracingForm({
  setting,
  onSaved,
}: {
  readonly setting: TracingSetting;
  readonly onSaved: () => void;
}) {
  const mutation = useMutation();
  const tester = useMutation();
  const [enabled, setEnabled] = useState(setting.enabled);
  const [endpoint, setEndpoint] = useState(setting.endpoint ?? "");
  const [capture, setCapture] = useState(setting.captureContent);
  const [headers, setHeaders] = useState("");
  const [clearHeaders, setClearHeaders] = useState(false);
  const [report, setReport] = useState<TracingTestReport | null>(null);
  const readOnly = setting.locked;
  const endpointChanged = endpoint.trim().replace(/\/+$/, "") !== (setting.endpoint ?? "");

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const update: TracingUpdate = {
      enabled,
      endpoint: endpoint.trim() === "" ? null : endpoint.trim(),
      captureContent: capture,
      ...(headers.trim() !== "" ? { headers } : clearHeaders ? { headers: null } : {}),
    };
    const done = await mutation.run(
      () => putTracing(update),
      (saved) =>
        saved.enabled
          ? "Tracing saved. Every service applies it within a minute."
          : "Tracing is off. Every service stops exporting within a minute.",
    );
    // The headers field is emptied whatever the outcome: values never stay on the page.
    setHeaders("");
    if (done) onSaved();
  }

  async function test() {
    setReport(null);
    await tester.run(
      () =>
        testTracing({
          ...(endpoint.trim() === "" ? {} : { endpoint: endpoint.trim() }),
          ...(headers.trim() === "" ? {} : { headers }),
        }),
      (res) => {
        setReport(res.test);
        return null;
      },
    );
  }

  return (
    <>
      {readOnly ? (
        <Notice tone="info" title="Set by Helm">
          This install keeps tracing in its Helm values (telemetry.locked), so this page is
          read-only. Change the values and upgrade the release to change it.
        </Notice>
      ) : null}
      {setting.headersUnavailable ? (
        <Notice tone="error" title="Auth headers cannot be opened">
          The stored headers were sealed with another envelope key, so tracing is off. Enter them
          again.
        </Notice>
      ) : null}
      <dl className="m-0 my-3 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 [&_dd]:m-0 [&_dt]:font-medium">
        <dt>Status</dt>
        <dd>
          <Badge tone={setting.exporting ? "running" : "neutral"}>
            {setting.exporting ? "Exporting" : "Off"}
          </Badge>
        </dd>
        <dt>Source</dt>
        <dd>{setting.source === "helm" ? "Helm values" : "Set here"}</dd>
        <dt>Allowed collectors</dt>
        <dd>
          {setting.allowedEgress.length === 0
            ? "None (Helm value telemetry.allowedEgress is empty)"
            : setting.allowedEgress.map((e) => `${e.cidr} on ${e.ports.join(", ")}`).join("; ")}
        </dd>
      </dl>
      <form onSubmit={save} aria-label="Tracing" noValidate>
        <ChoiceGroup legend="Tracing" stacked className="my-4">
          <Checkbox
            label="Export traces"
            hint="Off: no service exports spans (within a minute of saving)."
            checked={enabled}
            disabled={readOnly}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          <Field
            label="Endpoint"
            hint={`The collector's OTLP/HTTP base URL; /v1/traces is appended. It must be inside the Helm value telemetry.allowedEgress${setting.helmEndpoint ? ` or be the Helm endpoint (${setting.helmEndpoint})` : ""}.`}
          >
            <TextInput
              type="url"
              autoComplete="off"
              spellCheck={false}
              maxLength={2048}
              className="w-full max-w-xl font-mono"
              value={endpoint}
              disabled={readOnly}
              onChange={(e) => setEndpoint(e.target.value)}
            />
          </Field>
          <Field
            label="Auth headers"
            hint={
              <>
                {headerSummary(setting)} Enter new ones as name=value, one per line, to replace them
                (for Langfuse: Authorization=Basic base64(public-key:secret-key)). Leave empty to
                keep them{endpointChanged ? "; a new endpoint drops them" : ""}.
              </>
            }
          >
            <Textarea
              rows={3}
              spellCheck={false}
              autoComplete="off"
              className="w-full max-w-xl font-mono"
              value={headers}
              disabled={readOnly || !setting.canStoreHeaders}
              onChange={(e) => setHeaders(e.target.value)}
            />
          </Field>
          {setting.headers.source !== "none" && !readOnly ? (
            <Checkbox
              label="Remove the auth headers"
              checked={clearHeaders}
              onChange={(e) => setClearHeaders(e.target.checked)}
            />
          ) : null}
          <Checkbox
            label="Capture content"
            hint="Adds prompts, tool input and output and query strings to spans (each cut to 4096 characters). Anyone who can read the collector can read them."
            checked={capture}
            disabled={readOnly}
            onChange={(e) => setCapture(e.target.checked)}
          />
        </ChoiceGroup>
        <div className="flex gap-2">
          {readOnly ? null : (
            <Button type="submit" variant="primary" disabled={mutation.pending}>
              Save tracing
            </Button>
          )}
          <Button onClick={() => void test()} disabled={tester.pending}>
            {tester.pending ? "Testing…" : "Test connection"}
          </Button>
        </div>
        <MutationStatus error={mutation.error} notice={mutation.notice} />
        <MutationStatus error={tester.error} notice={null} />
        {report ? (
          <Notice tone={report.ok ? "success" : "error"} role="status" title="Test connection">
            {report.message}
            {report.status === null ? "" : ` (HTTP ${report.status}, ${report.durationMs} ms)`}
          </Notice>
        ) : null}
      </form>
    </>
  );
}
