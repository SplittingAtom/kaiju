/**
 * Shutdown state of this process (KOBE-1155): set when SIGTERM arrives, so `/readyz` answers 503
 * and the pod leaves the Service's endpoints while it drains (the chart's preStop sleep gives the
 * ingress the same moment to stop sending new requests). `/healthz` stays up: liveness must not
 * restart a draining pod.
 */
let draining = false;

export function markDraining(): void {
  draining = true;
}

export function isDraining(): boolean {
  return draining;
}

/** Tests only: a fresh process state. */
export function resetDrainingForTests(): void {
  draining = false;
}
