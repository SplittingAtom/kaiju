{{/*
OpenTelemetry tracing (KOBE-10, spec D31) for the server, scheduler, MCP proxy, egress proxy and
model gateway. Nothing is set without `telemetry.endpoint`, which keeps tracing off. Spans carry
metadata only unless `telemetry.captureContent` is true (an install-level opt-in). Written with
`default dict` so `helm upgrade --reuse-values` from an older release still renders.
*/}}
{{- define "kaiju.telemetryEnv" -}}
{{- $t := .Values.telemetry | default dict -}}
{{- if $t.endpoint }}
- name: KAIJU_OTEL_ENDPOINT
  value: {{ $t.endpoint | quote }}
- name: KAIJU_OTEL_CAPTURE_CONTENT
  value: {{ ternary "true" "false" (eq (toString $t.captureContent) "true") | quote }}
{{- if $t.headersSecret }}
- name: KAIJU_OTEL_HEADERS
  valueFrom:
    secretKeyRef:
      name: {{ $t.headersSecret | quote }}
      key: headers
{{- end }}
{{- end }}
{{- if $t.allowedEgress }}
- name: KAIJU_OTEL_ALLOWED_EGRESS
  value: {{ $t.allowedEgress | toJson | quote }}
{{- end }}
{{- if $t.locked }}
- name: KAIJU_OTEL_LOCKED
  value: "true"
{{- end }}
{{- end -}}

{{/*
The proxies, the model gateway and the scheduler (KOBE-932) ask the server's internal listener for
the tracing configuration in force (KOBE-643: the Site console's setting, applied without a
restart), each with its own internal key. Call with (dict "root" . "secret" <Secret name>).
*/}}
{{- define "kaiju.telemetryConfigEnv" -}}
- name: KAIJU_OTEL_CONFIG_URL
  value: {{ printf "http://%s-server:%s" (include "kaiju.fullname" .root) (include "kaiju.serverInternalPort" .root) | quote }}
- name: KAIJU_OTEL_CONFIG_KEY
  valueFrom:
    secretKeyRef:
      name: {{ .secret }}
      key: key
{{- end -}}

{{/*
The egress proxy's tracing (KOBE-643): it carries sandbox traffic, so it never dials a collector
and never holds the collector's URL or headers. It asks the server for the setting in force and
exports its spans to the server's internal relay route, which forwards them.
*/}}
{{- define "kaiju.telemetryRelayEnv" -}}
- name: KAIJU_OTEL_RELAY
  value: "true"
{{ include "kaiju.telemetryConfigEnv" . }}
{{- end -}}

{{/* The model gateway's key for the tracing configuration (KOBE-643). */}}
{{- define "kaiju.gatewayInternalKeySecretName" -}}
{{- $t := .Values.telemetry | default dict -}}
{{- default (printf "%s-model-gateway-internal" (include "kaiju.fullname" .)) $t.gatewayInternalKeySecret -}}
{{- end -}}

{{/* Server env: the key the model gateway presents for the tracing configuration (KOBE-643). */}}
{{- define "kaiju.serverGatewayKeyEnv" -}}
- name: KAIJU_MODEL_GATEWAY_INTERNAL_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "kaiju.gatewayInternalKeySecretName" . }}
      key: key
{{- end -}}

{{/* The scheduler's key for the tracing configuration (KOBE-932). */}}
{{- define "kaiju.schedulerInternalKeySecretName" -}}
{{- $t := .Values.telemetry | default dict -}}
{{- default (printf "%s-scheduler-internal" (include "kaiju.fullname" .)) $t.schedulerInternalKeySecret -}}
{{- end -}}

{{/* Server env: the key the scheduler presents for the tracing configuration (KOBE-932). */}}
{{- define "kaiju.serverSchedulerKeyEnv" -}}
- name: KAIJU_SCHEDULER_INTERNAL_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "kaiju.schedulerInternalKeySecretName" . }}
      key: key
{{- end -}}

{{/*
NetworkPolicy egress rules to the collectors the Site console may choose (telemetry.allowedEgress,
KOBE-643): one rule per entry, its CIDR on its ports. Indented as items of `egress:`.
*/}}
{{- define "kaiju.telemetryEgressRules" -}}
{{- $t := .Values.telemetry | default dict -}}
{{- range $t.allowedEgress }}
- to:
    - ipBlock:
        cidr: {{ .cidr | quote }}
  ports:
    {{- range .ports }}
    - protocol: TCP
      port: {{ int . }}
    {{- end }}
{{- end }}
{{- end -}}
