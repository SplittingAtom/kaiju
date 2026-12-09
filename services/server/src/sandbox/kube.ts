import {
  ApiException,
  AuthenticationV1Api,
  CoreV1Api,
  KubeConfig,
  type Configuration,
  type HttpMethod,
  KubernetesObjectApi,
  PatchStrategy,
  type KubernetesObject,
} from "@kubernetes/client-node";
import type { KubeObject } from "./manifests.js";

/**
 * The narrow Kubernetes surface the sandbox provider uses, so tests run against an in-memory fake
 * (src/testing/fake-kube.ts) and the real client stays a thin adapter.
 */
export interface ObjectRef {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}

export interface TokenReviewResult {
  readonly authenticated: boolean;
  readonly audiences: readonly string[];
  readonly username?: string;
  readonly extra: Readonly<Record<string, readonly string[]>>;
}

export interface DeleteOptions {
  readonly gracePeriodSeconds?: number;
  /**
   * KOBE-739: delete only that object: the API server answers 409 Conflict when the object under
   * this name now has another UID (or resourceVersion), i.e. it was replaced.
   */
  readonly preconditions?: { readonly uid?: string; readonly resourceVersion?: string };
  /** A server-side dry run: admission runs, nothing is deleted (the admission self-check). */
  readonly dryRun?: boolean;
  /** Default `Background`; a Workspace's namespace is deleted in the foreground (KOBE-795). */
  readonly propagationPolicy?: "Background" | "Foreground";
}

export interface KubeClient {
  /** Server-side apply (field manager `kaiju-server`, force): create or converge. */
  apply(object: KubeObject): Promise<KubeObject>;
  /** Plain create; throws KubeApiError with status 409 when the object exists. */
  create(object: KubeObject, options?: { readonly dryRun?: boolean }): Promise<KubeObject>;
  /** undefined when the object does not exist. */
  get(ref: ObjectRef): Promise<KubeObject | undefined>;
  /** Lists in a namespace, or cluster-wide for cluster-scoped kinds (namespace undefined). */
  list(
    apiVersion: string,
    kind: string,
    namespace?: string,
    labelSelector?: string,
    options?: ListOptions,
  ): Promise<KubeObject[]>;
  /**
   * JSON merge patch (RFC 7386) of an existing object. With `resourceVersion` the API server
   * refuses the patch (KubeApiError 409) if the object changed since it was read.
   */
  patch(
    ref: ObjectRef,
    patch: Readonly<Record<string, unknown>>,
    options?: { readonly resourceVersion?: string },
  ): Promise<KubeObject>;
  /**
   * Deletes with background propagation (unless told otherwise); a missing object is not an error. `gracePeriodSeconds: 0`
   * removes a pod at once (KOBE-739: one on a lost node can never finish terminating).
   */
  delete(ref: ObjectRef, options?: DeleteOptions): Promise<void>;
  reviewToken(token: string, audiences: readonly string[]): Promise<TokenReviewResult>;
  /**
   * The (first `limitBytes` of the) log of a pod's container, stdout and stderr together; undefined
   * when the pod does not exist. Used to collect an Orbit eval's result (KOBE-93).
   */
  logs(
    ref: ObjectRef,
    options: { readonly container: string; readonly limitBytes: number },
  ): Promise<string | undefined>;
}

/** Bounds for a list (KOBE-950): the System health reads abort and page theirs. */
export interface ListOptions {
  /** Aborts the HTTP request itself (not only the wait for it). */
  readonly signal?: AbortSignal;
  /** Page with `limit` and `continue`, this many items a page. */
  readonly pageSize?: number;
  /** Refuse (throw) rather than read past this many items. */
  readonly maxItems?: number;
}

export class KubeApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "KubeApiError";
  }
}

export const isKubeStatus = (err: unknown, status: number): boolean =>
  err instanceof KubeApiError && err.status === status;

export const KUBE_API_TIMEOUT_MS = 10_000;

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Kubernetes API ${what} timed out after ${ms} ms`)),
      ms,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * The Kubernetes Status message from a client error body. @kubernetes/client-node passes the raw
 * response text (a JSON Status) as the body; older paths pass a parsed object.
 */
export function statusMessage(body: unknown): string | undefined {
  let value = body;
  if (typeof body === "string") {
    try {
      value = JSON.parse(body) as unknown;
    } catch {
      return body.slice(0, 500) || undefined;
    }
  }
  const message = (value as { message?: unknown } | null | undefined)?.message;
  return typeof message === "string" ? message : undefined;
}

/** Normalises client errors: status code and the API's message, never request bodies. */
function translate(err: unknown, what: string): never {
  if (err instanceof ApiException) {
    const detail = statusMessage(err.body) ?? `HTTP ${err.code}`;
    throw new KubeApiError(err.code, `Kubernetes API ${what}: ${detail}`);
  }
  throw err instanceof Error ? err : new Error(String(err));
}

const describe = (ref: ObjectRef): string =>
  `${ref.kind} ${ref.namespace ? `${ref.namespace}/` : ""}${ref.name}`;

interface Header {
  apiVersion: string;
  kind: string;
  metadata: { name: string; namespace?: string };
}

const header = (ref: ObjectRef): Header => ({
  apiVersion: ref.apiVersion,
  kind: ref.kind,
  metadata: { name: ref.name, ...(ref.namespace ? { namespace: ref.namespace } : {}) },
});

/**
 * The per-request configuration that carries `signal` into the HTTP request (KOBE-950).
 * `KubernetesObjectApi.list` takes only its base server from the options it is given (auth and
 * middleware stay the client's), so the base server is wrapped to set the signal on the request.
 */
function withSignal(
  objects: KubernetesObjectApi,
  signal: AbortSignal | undefined,
): Configuration | undefined {
  if (signal === undefined) return undefined;
  const config = (objects as unknown as { configuration: Configuration }).configuration;
  const base = config.baseServer;
  return {
    ...config,
    baseServer: {
      makeRequestContext: (endpoint: string, method: HttpMethod) => {
        const ctx = base.makeRequestContext(endpoint, method);
        ctx.setSignal(signal);
        return ctx;
      },
    },
  } as Configuration;
}

/** JSON round trip: typed client models (Date fields, classes) become plain JSON objects. */
const plain = <T>(value: T): KubeObject => JSON.parse(JSON.stringify(value)) as KubeObject;

/**
 * Uses the in-cluster ServiceAccount (or local kubeconfig). `fieldManager` is the server-side
 * apply field manager: `SandboxNames.fieldManager` of the configured prefix (KOBE-751), so an
 * install keeps the manager that owns its objects' fields.
 */
export function createKubeClient(
  fieldManager: string,
  timeoutMs = KUBE_API_TIMEOUT_MS,
): KubeClient {
  const FIELD_MANAGER = fieldManager;
  const kc = new KubeConfig();
  kc.loadFromDefault();
  const objects = KubernetesObjectApi.makeApiClient(kc);
  const auth = kc.makeApiClient(AuthenticationV1Api);
  const core = kc.makeApiClient(CoreV1Api);

  const call = async <T>(what: string, fn: () => Promise<T>): Promise<T> => {
    try {
      return await withTimeout(fn(), timeoutMs, what);
    } catch (err) {
      return translate(err, what);
    }
  };

  return {
    apply: async (object) =>
      plain(
        await call(`apply ${describe({ ...object, ...object.metadata })}`, () =>
          objects.patch(
            object as unknown as KubernetesObject,
            undefined,
            undefined,
            FIELD_MANAGER,
            true,
            PatchStrategy.ServerSideApply,
          ),
        ),
      ),
    create: async (object, options) =>
      plain(
        await call(`create ${describe({ ...object, ...object.metadata })}`, () =>
          objects.create(
            object as unknown as KubernetesObject,
            undefined,
            options?.dryRun ? "All" : undefined,
            FIELD_MANAGER,
          ),
        ),
      ),
    async get(ref) {
      try {
        return plain(await call(`get ${describe(ref)}`, () => objects.read(header(ref))));
      } catch (err) {
        if (isKubeStatus(err, 404)) return undefined;
        throw err;
      }
    },
    list: async (apiVersion, kind, namespace, labelSelector, options = {}) => {
      const what = `list ${kind} in ${namespace ?? "cluster"}`;
      const config = withSignal(objects, options.signal);
      const items: KubeObject[] = [];
      let token: string | undefined;
      do {
        const page = await call(what, () =>
          objects.list(
            apiVersion,
            kind,
            namespace,
            undefined,
            undefined,
            undefined,
            undefined,
            labelSelector,
            options.pageSize,
            token,
            config,
          ),
        );
        for (const item of page.items) items.push(plain(item));
        if (options.maxItems !== undefined && items.length > options.maxItems) {
          throw new Error(`Kubernetes API ${what}: more than ${options.maxItems} items`);
        }
        // Typed lists name it `_continue`; lists of custom resources keep the wire name.
        const meta = page.metadata as { _continue?: string; continue?: string } | undefined;
        const next = meta?._continue || meta?.continue;
        token = options.pageSize === undefined || !next ? undefined : next;
      } while (token !== undefined);
      return items;
    },
    patch: async (ref, body, options) =>
      plain(
        await call(`patch ${describe(ref)}`, () => {
          const head = header(ref);
          const object = {
            ...body,
            apiVersion: head.apiVersion,
            kind: head.kind,
            metadata: {
              ...head.metadata,
              ...(options?.resourceVersion ? { resourceVersion: options.resourceVersion } : {}),
            },
          };
          return objects.patch(
            object as unknown as KubernetesObject,
            undefined,
            undefined,
            FIELD_MANAGER,
            undefined,
            PatchStrategy.MergePatch,
          );
        }),
      ),
    async delete(ref, options) {
      try {
        await call(`delete ${describe(ref)}`, () =>
          objects.delete(
            header(ref),
            undefined,
            options?.dryRun ? "All" : undefined,
            options?.gracePeriodSeconds,
            undefined,
            options?.propagationPolicy ?? "Background",
            options?.preconditions ? { preconditions: { ...options.preconditions } } : undefined,
          ),
        );
      } catch (err) {
        if (!isKubeStatus(err, 404)) throw err;
      }
    },
    async logs(ref, options) {
      try {
        return await call(`read log of ${describe(ref)}`, () =>
          core.readNamespacedPodLog({
            name: ref.name,
            namespace: ref.namespace ?? "default",
            container: options.container,
            limitBytes: options.limitBytes,
          }),
        );
      } catch (err) {
        if (isKubeStatus(err, 404)) return undefined;
        throw err;
      }
    },
    async reviewToken(token, audiences) {
      const review = await call("create TokenReview", () =>
        auth.createTokenReview({
          body: {
            apiVersion: "authentication.k8s.io/v1",
            kind: "TokenReview",
            spec: { token, audiences: [...audiences] },
          },
        }),
      );
      const status = review.status ?? {};
      const username = status.user?.username;
      return {
        authenticated: status.authenticated === true,
        audiences: status.audiences ?? [],
        ...(username ? { username } : {}),
        extra: status.user?.extra ?? {},
      };
    },
  };
}
