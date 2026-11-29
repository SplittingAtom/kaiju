import type { Attributes, ObservableResult } from "@opentelemetry/api";
import { PrometheusExporter, PrometheusSerializer } from "@opentelemetry/exporter-prometheus";
import {
  DataPointType,
  MeterProvider,
  type MetricData,
  type ResourceMetrics,
} from "@opentelemetry/sdk-metrics";
import {
  assertLabelNames,
  assertMetricName,
  labelValue,
  teamLabelValue,
  type LabelInput,
  type LabelName,
  type MetricKind,
} from "./naming.js";

/** Default histogram buckets for durations in seconds (5 ms .. 10 min). */
export const SECONDS_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600,
];

/** Distinct label sets kept per metric before new ones are recorded as `overflow`. */
export const DEFAULT_MAX_SERIES = 500;

export type Labels<L extends LabelName> = { readonly [K in L]: LabelInput };

export interface MetricDefinition<L extends LabelName = LabelName> {
  /** `kaiju_...`, with its unit; counters end in `_total` (naming.ts). */
  readonly name: string;
  /** One sentence for `# HELP`; documented in docs/metrics.md too. */
  readonly help: string;
  /** Label names from the allowlist, all always given when recording. */
  readonly labels: readonly L[];
  /** Adds an opaque `team` label when the install turns it on (`metrics.teamLabel`). */
  readonly team?: boolean;
}

export interface HistogramDefinition<L extends LabelName> extends MetricDefinition<L> {
  readonly buckets?: readonly number[];
}

export interface Counter<L extends LabelName> {
  inc(labels: Labels<L>, by?: number, team?: string): void;
}
export interface Histogram<L extends LabelName> {
  observe(labels: Labels<L>, value: number, team?: string): void;
}
export interface Gauge<L extends LabelName> {
  set(labels: Labels<L>, value: number): void;
}
export interface Observation<L extends LabelName> {
  readonly labels: Labels<L>;
  readonly value: number;
}

export interface DefinedMetric {
  readonly name: string;
  readonly help: string;
  readonly kind: MetricKind;
  readonly labels: readonly string[];
  readonly team: boolean;
}

export interface RegistryOptions {
  readonly maxSeries?: number;
}

/**
 * Kaiju's metrics: an OpenTelemetry MeterProvider read by a Prometheus exporter whose own server
 * never starts (the service's metrics listener serves `text()`, server.ts). Every metric is
 * defined through this class so names, labels and cardinality follow naming.ts.
 */
export class MetricsRegistry {
  private readonly exporter = new PrometheusExporter({
    preventServerStart: true,
    withoutScopeInfo: true,
    withoutTargetInfo: true,
  });
  private readonly serializer = new PrometheusSerializer(undefined, false, undefined, true, true);
  private readonly meter;
  private readonly defined: DefinedMetric[] = [];
  private readonly series = new Map<string, Set<string>>();
  private readonly maxSeries: number;
  private teamLabel = false;

  constructor(options: RegistryOptions = {}) {
    this.maxSeries = options.maxSeries ?? DEFAULT_MAX_SERIES;
    const provider = new MeterProvider({ readers: [this.exporter] });
    this.meter = provider.getMeter("kaiju");
  }

  /** Install-level switches (from the metrics config at startup). */
  configure(options: { readonly teamLabel?: boolean }): void {
    this.teamLabel = options.teamLabel ?? this.teamLabel;
  }

  counter<L extends LabelName>(def: MetricDefinition<L>): Counter<L> {
    this.define("counter", def);
    const c = this.meter.createCounter(def.name, { description: def.help });
    return {
      inc: (labels, by = 1, team) => {
        if (by >= 0) c.add(by, this.attributes(def, labels, team));
      },
    };
  }

  histogram<L extends LabelName>(def: HistogramDefinition<L>): Histogram<L> {
    this.define("histogram", def);
    const h = this.meter.createHistogram(def.name, {
      description: def.help,
      advice: { explicitBucketBoundaries: [...(def.buckets ?? SECONDS_BUCKETS)] },
    });
    return {
      observe: (labels, value, team) => {
        if (Number.isFinite(value) && value >= 0)
          h.record(value, this.attributes(def, labels, team));
      },
    };
  }

  gauge<L extends LabelName>(def: MetricDefinition<L>): Gauge<L> {
    this.define("gauge", def);
    const g = this.meter.createGauge(def.name, { description: def.help });
    return {
      set: (labels, value) => {
        if (Number.isFinite(value)) g.record(value, this.attributes(def, labels, undefined));
      },
    };
  }

  /** A gauge read at scrape time; the callback must be cheap (in-memory state only). */
  observe<L extends LabelName>(
    def: MetricDefinition<L>,
    callback: () => readonly Observation<L>[],
  ): void {
    this.define("gauge", def);
    const g = this.meter.createObservableGauge(def.name, { description: def.help });
    g.addCallback((result: ObservableResult) => {
      for (const o of callback()) {
        if (Number.isFinite(o.value)) result.observe(o.value, this.attributes(def, o.labels));
      }
    });
  }

  /** The Prometheus text exposition of every metric. */
  async text(): Promise<string> {
    const { resourceMetrics } = await this.exporter.collect();
    return this.serializer.serialize(resourceMetrics);
  }

  /**
   * Tests and checks: the sum of a counter's or gauge's points (a histogram's count) whose labels
   * include `labels`; 0 when none.
   */
  async value(name: string, labels: Readonly<Record<string, string>> = {}): Promise<number> {
    const { resourceMetrics } = await this.exporter.collect();
    let total = 0;
    for (const metric of metricsOf(resourceMetrics)) {
      if (metric.descriptor.name !== name) continue;
      for (const point of metric.dataPoints) {
        if (!Object.entries(labels).every(([k, v]) => point.attributes[k] === v)) continue;
        total +=
          metric.dataPointType === DataPointType.HISTOGRAM
            ? (point.value as { count: number }).count
            : (point.value as number);
      }
    }
    return total;
  }

  definitions(): readonly DefinedMetric[] {
    return this.defined;
  }

  private define(kind: MetricKind, def: MetricDefinition): void {
    assertMetricName(kind, def.name);
    assertLabelNames(def.name, def.labels);
    if (this.defined.some((d) => d.name === def.name)) {
      throw new Error(`metric ${def.name} defined twice`);
    }
    this.defined.push({
      name: def.name,
      help: def.help,
      kind,
      labels: def.labels,
      team: def.team ?? false,
    });
    this.series.set(def.name, new Set());
  }

  /** Declared labels only, sanitised values, the team when on, capped series. */
  private attributes(
    def: MetricDefinition,
    labels: Readonly<Record<string, LabelInput>>,
    team?: string,
  ): Attributes {
    const out: Record<string, string> = {};
    for (const name of def.labels) out[name] = labelValue(labels[name]);
    const t = def.team && this.teamLabel ? teamLabelValue(team) : undefined;
    if (t !== undefined) out.team = t;
    const key = JSON.stringify(out);
    const seen = this.series.get(def.name) as Set<string>;
    if (seen.has(key)) return out;
    if (seen.size < this.maxSeries) {
      seen.add(key);
      return out;
    }
    return Object.fromEntries(Object.keys(out).map((k) => [k, "overflow"]));
  }
}

function metricsOf(resourceMetrics: ResourceMetrics): MetricData[] {
  return resourceMetrics.scopeMetrics.flatMap((s) => s.metrics);
}
