import { READY, defineSiteSection } from "../types";

export default defineSiteSection({
  id: "observability",
  label: "Observability",
  description:
    "Tracing: where Kaiju sends its OpenTelemetry spans, the collector's auth headers and whether spans carry content.",
  group: "System",
  order: 16,
  minRole: "admin",
  status: READY,
});
