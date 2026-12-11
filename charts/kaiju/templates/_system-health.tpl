{{/* System health (KOBE-928): the thresholds override (one JSON object, validated by the server)
  and the optional Prometheus for the server. Empty when nothing is set. */}}
{{- define "kaiju.systemHealthEnv" -}}
{{- $sh := .Values.systemHealth | default dict -}}
{{- with $sh.thresholds }}
- name: KAIJU_SYSTEM_HEALTH_THRESHOLDS
  value: {{ toJson . | quote }}
{{- end }}
{{- $p := $sh.prometheus | default dict -}}
{{- if $p.url }}
- name: KAIJU_SYSTEM_HEALTH_PROMETHEUS_URL
  value: {{ $p.url | quote }}
{{- if $p.bearerTokenSecret }}
- name: KAIJU_SYSTEM_HEALTH_PROMETHEUS_TOKEN
  valueFrom:
    secretKeyRef:
      name: {{ $p.bearerTokenSecret | quote }}
      key: token
{{- end }}
{{- end }}
{{- $lh := $sh.longhorn | default dict -}}
{{- if $lh.enabled }}
{{- /* KOBE-929: the longhorn check lists volumes there (the Role of system-health-rbac.yaml). */}}
- name: KAIJU_SYSTEM_HEALTH_LONGHORN_NAMESPACE
  value: {{ $lh.namespace | quote }}
{{- end }}
{{- if ($sh.testOverrides | default dict).enabled }}
{{- /* KOBE-931: test installs only; the server's test-override routes answer 404 without it. */}}
- name: KAIJU_SYSTEM_HEALTH_TEST_OVERRIDES
  value: "true"
{{- end }}
{{- $pv := $sh.postgresVolume | default dict -}}
{{- if and (ne .Values.postgres.mode "cnpg") (or $pv.namespace $pv.claim) }}
{{- if not (and $pv.namespace $pv.claim) }}
{{- fail "systemHealth.postgresVolume needs both namespace and claim" }}
{{- end }}
{{- /* KOBE-966: the external Postgres' volume the pg_disk check reads from Prometheus. */}}
- name: KAIJU_SYSTEM_HEALTH_PG_VOLUME
  value: {{ printf "%s/%s" $pv.namespace $pv.claim | quote }}
{{- end }}
{{- if and (eq .Values.postgres.mode "cnpg") ($sh.cnpg | default dict).enabled }}
{{- /* KOBE-930: the CNPG Cluster the pg_replication and backup_age checks read (Role above). */}}
- name: KAIJU_SYSTEM_HEALTH_CNPG_CLUSTER
  value: {{ printf "%s-pg" (include "kaiju.fullname" .) | quote }}
{{- end }}
{{- end -}}

{{/* The server's egress rule to Prometheus (server.networkPolicy.restrictEgress), when a URL and
  where it runs are set. */}}
{{- define "kaiju.systemHealthEgressRule" -}}
{{- $p := (.Values.systemHealth | default dict).prometheus | default dict -}}
{{- if and $p.url $p.namespaceSelector (not $p.podSelector) }}
{{- fail "systemHealth.prometheus.namespaceSelector needs systemHealth.prometheus.podSelector too: a namespace alone would open the port to every pod there (e.g. podSelector: {app.kubernetes.io/name: prometheus})" }}
{{- end }}
{{- if and $p.url (or $p.namespaceSelector $p.podSelector) }}
# System health (KOBE-928): Prometheus, fixed queries only (systemHealth.prometheus).
- to:
    - {{- with $p.namespaceSelector }}
      namespaceSelector:
        matchLabels:
          {{- toYaml . | nindent 10 }}
      {{- end }}
      {{- with $p.podSelector }}
      podSelector:
        matchLabels:
          {{- toYaml . | nindent 10 }}
      {{- end }}
  ports:
    - protocol: TCP
      port: {{ int $p.port }}
{{- end }}
{{- end -}}
