import type { SystemCheckContext, SystemCheckDef } from "../../checks.js";
import { percent } from "../../thresholds.js";
import { docsAnchor, FAST_MS, someOf, thresholdsOf, unknown, type Result } from "./common.js";
import {
  containers,
  isActive,
  nodeInfo,
  normaliseImage,
  podComponent,
  podNode,
  podRequests,
  type NodeInfo,
} from "./pods.js";
import {
  readFailure,
  readTeams,
  withUnread,
  type KubeHealthReader,
  type TeamNamespace,
} from "./sources.js";
import { isIsolationHandler } from "../../../isolation/runtime-class.js";
import type { KubeObject } from "../../../sandbox/manifests.js";

/**
 * Node checks of SH-2 (KOBE-929, spec §4.1): `node_allocation` (Kaiju's own pods' requests vs a
 * node's allocatable, decision D3: no cluster-wide pod list, so other apps' pods are not counted),
 * `node_images` (the sandbox and server images on every Ready node) and `isolation` (the
 * isolation gate's RuntimeClass check, as the isolation page shows it).
 */

const NOT_VISIBLE = "Not visible to Kaiju";

type Read<T> = { ok: true; value: T } | { ok: false; reason: string };

async function read<T>(what: string, fn: () => Promise<T>): Promise<Read<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    return { ok: false, reason: readFailure(err, what) };
  }
}

/**
 * Kaiju's pods in the release namespace and in every team namespace; `failed` lists the team
 * namespaces that could not be read (KOBE-950: the others still count).
 */
export async function allKaijuPods(
  kube: KubeHealthReader,
): Promise<Read<{ pods: KubeObject[]; failed: readonly TeamNamespace[] }>> {
  const release = await read("Kaiju's pods", () => kube.releasePods());
  if (!release.ok) return release;
  const perTeam = await readTeams(
    kube,
    "sandbox pods",
    (ns) => kube.teamPods(ns),
    "Workspace namespaces",
  );
  if (!perTeam.ok) return perTeam;
  const pods = [...release.value, ...perTeam.teams.flatMap((t) => t.items)];
  return { ok: true, value: { pods, failed: perTeam.failed } };
}

interface NodeShare {
  readonly node: string;
  readonly kind: "CPU" | "memory";
  readonly share: number;
}

/** Each node's highest requested share (CPU or memory) by Kaiju's pods; exported for tests. */
export function requestedShares(
  nodes: readonly NodeInfo[],
  pods: readonly KubeObject[],
): NodeShare[] {
  const sums = new Map<string, { cpu: number; memory: number }>();
  for (const p of pods) {
    const node = podNode(p);
    if (node === undefined || !isActive(p)) continue;
    const r = podRequests(p);
    const s = sums.get(node) ?? { cpu: 0, memory: 0 };
    sums.set(node, { cpu: s.cpu + r.cpu, memory: s.memory + r.memory });
  }
  return nodes.flatMap((n) => {
    const s = sums.get(n.name) ?? { cpu: 0, memory: 0 };
    const cpu = n.cpuAllocatable ? s.cpu / n.cpuAllocatable : 0;
    const memory = n.memoryAllocatable ? s.memory / n.memoryAllocatable : 0;
    return [
      cpu >= memory
        ? { node: n.name, kind: "CPU", share: cpu }
        : { node: n.name, kind: "memory", share: memory },
    ];
  });
}

export const nodeAllocationCheck: SystemCheckDef = {
  id: "node_allocation",
  title: "Node capacity (Kaiju's share)",
  card: "compute",
  intervalMs: FAST_MS,
  href: "/admin/site/teams",
  docs: docsAnchor("node_allocation"),
  threshold: ({ node_allocation: t }) =>
    `Problem: Kaiju's pods request ${percent(t.requestedShareRed)} of a node's CPU or memory; ` +
    `warning: ${percent(t.requestedShareYellow)} (other apps' pods are not counted)`,
  async run(ctx: SystemCheckContext): Promise<Result> {
    const kube = ctx.cluster?.kube;
    if (kube === undefined) return unknown(NOT_VISIBLE);
    const nodes = await read("nodes", () => kube.nodes());
    if (!nodes.ok) return unknown(nodes.reason);
    const pods = await allKaijuPods(kube);
    if (!pods.ok) return unknown(pods.reason);
    const infos = nodes.value.map(nodeInfo).filter((n) => n.ready);
    if (infos.length === 0) return unknown("No ready nodes listed");
    const shares = requestedShares(infos, pods.value.pods).sort((a, b) => b.share - a.share);
    return withUnread(ctx, "node_allocation", judgeShares(ctx, shares), pods.value.failed);
  },
};

function judgeShares(ctx: SystemCheckContext, shares: readonly NodeShare[]): Result {
  const top = shares[0] as NodeShare;
  const t = thresholdsOf(ctx).node_allocation;
  const value = percent(top.share);
  const over = (limit: number) => shares.filter((s) => s.share >= limit).map((s) => s.node);
  const red = over(t.requestedShareRed);
  if (red.length > 0) {
    return {
      status: "red",
      label: `Kaiju's share of requests nearly full on ${someOf(red)}`,
      value,
    };
  }
  const yellow = over(t.requestedShareYellow);
  if (yellow.length > 0) {
    return {
      status: "yellow",
      label: `Kaiju's share of requests high on ${someOf(yellow)}`,
      value,
    };
  }
  return {
    status: "green",
    label: `Kaiju's share of requests: at most ${value} ${top.kind} on any node`,
    value,
  };
}

/** The images every node should hold: the sandbox image and the server's (also the scheduler's). */
function expectedImages(ctx: SystemCheckContext, releasePods: readonly KubeObject[]): string[] {
  const out = new Set<string>();
  const sandbox = ctx.cluster?.sandboxImage;
  if (sandbox) out.add(normaliseImage(sandbox));
  for (const p of releasePods) {
    if (podComponent(p) !== "server") continue;
    for (const c of containers(p))
      if (typeof c.image === "string") out.add(normaliseImage(c.image));
  }
  return [...out];
}

/** At the kubelet's default cap a node's image list may leave ours out: not judged. */
export const NODE_IMAGES_CAP = 50;

export const nodeImagesCheck: SystemCheckDef = {
  id: "node_images",
  title: "Images on nodes",
  card: "compute",
  intervalMs: FAST_MS,
  href: null,
  docs: docsAnchor("node_images"),
  threshold: () => "Warning: the sandbox or server image is missing on a ready node",
  async run(ctx: SystemCheckContext): Promise<Result> {
    const kube = ctx.cluster?.kube;
    if (kube === undefined) return unknown(NOT_VISIBLE);
    const nodes = await read("nodes", () => kube.nodes());
    if (!nodes.ok) return unknown(nodes.reason);
    const release = await read("Kaiju's pods", () => kube.releasePods());
    if (!release.ok) return unknown(release.reason);
    const images = expectedImages(ctx, release.value);
    if (images.length === 0) return unknown("No Kaiju images known");
    const ready = nodes.value.map(nodeInfo).filter((n) => n.ready && !n.unschedulable);
    if (ready.length === 0) return unknown("No ready nodes listed");
    const missing: string[] = [];
    let judged = 0;
    for (const n of ready) {
      const lacks = images.some((i) => !n.images.has(i));
      if (lacks && n.imageCount >= NODE_IMAGES_CAP) continue; // list capped: can't tell
      judged++;
      if (lacks) missing.push(n.name);
    }
    if (judged === 0) return unknown("Nodes list too many images to tell");
    const value = `${judged - missing.length} of ${judged}`;
    if (missing.length > 0) {
      return { status: "yellow", label: `Images missing on ${someOf(missing)}`, value };
    }
    const where =
      judged === ready.length ? "every ready node" : `${judged} of ${ready.length} ready nodes`;
    return { status: "green", label: `Images present on ${where}`, value };
  },
};

export const isolationCheck: SystemCheckDef = {
  id: "isolation",
  title: "Sandbox isolation",
  card: "compute",
  intervalMs: FAST_MS,
  href: "/admin/site/isolation",
  docs: docsAnchor("isolation"),
  threshold: () => "Problem: no gVisor or Kata runtime (agents are disabled)",
  async run(ctx: SystemCheckContext): Promise<Result> {
    const state = ctx.cluster?.isolation?.();
    if (state === undefined) return unknown(NOT_VISIBLE);
    if (state.state === "checking") return unknown("Isolation check still running");
    if (state.state === "missing") {
      return { status: "red", label: "No isolation runtime: agents are disabled" };
    }
    // The handler comes from the cluster: shown only when it is one the gate accepts.
    if (!isIsolationHandler(state.handler)) return { status: "green", label: "Runtime verified" };
    const kind = state.handler === "runsc" ? "gVisor" : "Kata";
    return { status: "green", label: `${kind} runtime verified`, value: state.handler };
  },
};
