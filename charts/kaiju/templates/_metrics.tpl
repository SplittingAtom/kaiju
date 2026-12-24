{{/*
Prometheus metrics (KOBE-854; docs/metrics.md). Every Kaiju Node service and the web serve
`/metrics` on their own port (`metrics.port`, never the Service's `http` port, so the ingress never
routes it). The metrics NetworkPolicy admits that port from `metrics.scraper` only, and never from a
team namespace; with no scraper set it admits nobody. Written with `default dict` so an upgrade with
values from an older release still renders.
*/}}
{{- define "kaiju.metricsValues" -}}
{{- $m := .Values.metrics | default dict -}}
{{- $scraper := $m.scraper | default dict -}}
{{- toJson (dict
  "enabled" (ne (toString $m.enabled) "false")
  "port" (int ($m.port | default 9464))
  "namespaceSelector" ($scraper.namespaceSelector | default dict)
  "podSelector" ($scraper.podSelector | default dict)
  "bearerTokenSecret" ($m.bearerTokenSecret | default "")
  "teamLabel" (eq (toString $m.teamLabel) "true")
  "podAnnotations" (eq (toString $m.podAnnotations) "true")
  "serviceMonitor" ($m.serviceMonitor | default dict)
  "grafanaDashboard" ($m.grafanaDashboard | default dict)
  "bifrost" ($m.bifrost | default dict)
  "cnpg" ($m.cnpg | default dict)
  "prometheusRule" ($m.prometheusRule | default dict)
) -}}
{{- end -}}

{{/* The components that serve /metrics on metrics.port. */}}
{{- define "kaiju.metricsComponents" -}}
["web", "server", "scheduler", "mcp-proxy", "egress-proxy", "model-gateway"]
{{- end -}}

{{/* True when a scraper selector is configured (else the port stays closed to everyone). */}}
{{- define "kaiju.metricsScraperSet" -}}
{{- $m := include "kaiju.metricsValues" . | fromJson -}}
{{- if or $m.namespaceSelector $m.podSelector }}true{{ end -}}
{{- end -}}

{{/* Refuses a scrape setup that the closed NetworkPolicy would silently defeat. */}}
{{- define "kaiju.validateMetrics" -}}
{{- $m := include "kaiju.metricsValues" . | fromJson -}}
{{- $cnpgScrape := eq (toString $m.cnpg.enabled) "true" -}}
{{- $wantsScrape := or (eq (toString $m.serviceMonitor.enabled) "true") $m.podAnnotations (eq (toString $m.bifrost.enabled) "true") $cnpgScrape -}}
{{- if and $wantsScrape (not $m.enabled) -}}
{{- fail "metrics.serviceMonitor, metrics.podAnnotations, metrics.bifrost and metrics.cnpg need metrics.enabled" -}}
{{- end -}}
{{- if and $cnpgScrape (ne .Values.postgres.mode "cnpg") -}}
{{- fail "metrics.cnpg scrapes the bundled Postgres and needs postgres.mode=cnpg; for an external Postgres use its own exporter" -}}
{{- end -}}
{{- $ns := index $m.namespaceSelector "kubernetes.io/metadata.name" | default "" -}}
{{- if and (eq $ns .Release.Namespace) (not $m.podSelector) -}}
{{- fail "metrics.scraper.namespaceSelector names Kaiju's own namespace without a podSelector: that would admit every Kaiju pod (the proxies and the model gateway among them) to the metrics port; set metrics.scraper.podSelector" -}}
{{- end -}}
{{- include "kaiju.validatePrometheusRule" . -}}
{{- if and $wantsScrape (not (include "kaiju.metricsScraperSet" .)) -}}
{{- fail "metrics.serviceMonitor, metrics.podAnnotations, metrics.bifrost and metrics.cnpg need metrics.scraper.namespaceSelector or metrics.scraper.podSelector: the metrics NetworkPolicy admits nobody else (docs/metrics.md)" -}}
{{- end -}}
{{- end -}}

{{/* Container env for a metrics-serving component. */}}
{{- define "kaiju.metricsEnv" -}}
{{- $m := include "kaiju.metricsValues" . | fromJson -}}
{{- if $m.enabled }}
- name: KAIJU_METRICS_PORT
  value: {{ $m.port | toString | quote }}
- name: KAIJU_METRICS_TEAM_LABEL
  value: {{ ternary "true" "false" $m.teamLabel | quote }}
{{- if $m.bearerTokenSecret }}
- name: KAIJU_METRICS_TOKEN
  valueFrom:
    secretKeyRef:
      name: {{ $m.bearerTokenSecret | quote }}
      key: token
{{- end }}
{{- end }}
{{- end -}}

{{/* Annotation-based scraping (metrics.podAnnotations), for Prometheus without the Operator. */}}
{{- define "kaiju.metricsPodAnnotations" -}}
{{- $m := include "kaiju.metricsValues" . | fromJson -}}
{{- if and $m.enabled $m.podAnnotations }}
prometheus.io/scrape: "true"
prometheus.io/port: {{ $m.port | toString | quote }}
prometheus.io/path: /metrics
{{- end }}
{{- end -}}

{{- /* The scraper as a NetworkPolicy peer. A namespace selector never matches a team namespace
  (sandboxes): the DoesNotExist expression is added whatever the selector says. A pod selector
  alone means the release namespace. */ -}}
{{- define "kaiju.metricsScraperPeer" -}}
{{- $m := include "kaiju.metricsValues" . | fromJson -}}
{{- $peer := dict -}}
{{- if $m.namespaceSelector -}}
{{- $notTeam := dict "key" "kobe.splittingatom.io/team-namespace" "operator" "DoesNotExist" -}}
{{- $_ := set $peer "namespaceSelector" (dict "matchLabels" $m.namespaceSelector "matchExpressions" (list $notTeam)) -}}
{{- end -}}
{{- if $m.podSelector -}}
{{- $_ := set $peer "podSelector" (dict "matchLabels" $m.podSelector) -}}
{{- end -}}
{{- toYaml (list $peer) -}}
{{- end }}


{{/* metrics.prometheusRule (KOBE-1004, KOBE-1072). The Postgres groups are left out without the
  bundled Postgres (postgres.mode=cnpg); the template refuses a rule with no group left. */}}
{{- define "kaiju.validatePrometheusRule" -}}
{{- $m := include "kaiju.metricsValues" . | fromJson -}}
{{- $pr := $m.prometheusRule -}}
{{- if eq (toString $pr.enabled) "true" -}}
{{- if not $m.enabled -}}
{{- fail "metrics.prometheusRule needs metrics.enabled" -}}
{{- end -}}
{{- $t := $pr.postgresCpuThrottling | default dict -}}
{{- if lt (float64 ($t.critical | default 0.25)) (float64 ($t.warning | default 0.1)) -}}
{{- fail "metrics.prometheusRule.postgresCpuThrottling.critical must not be below its warning threshold" -}}
{{- end -}}
{{- end -}}
{{- end -}}
