"use client";

import type { ReactNode } from "react";

/**
 * A JSON value as a collapsible tree (KOBE-972, the audit event's detail panel): objects and arrays
 * are native disclosure widgets (`<details>`, open to `openDepth`), scalars are plain text in their
 * JSON form. Never markup: every value is rendered as text. `action(path, value)` may add a control
 * beside a scalar (the viewer's "Search for this value").
 */
export function JsonTree({
  value,
  label,
  openDepth = 2,
  action,
}: {
  readonly value: unknown;
  /** The accessible name of the tree ("Event as JSON"). */
  readonly label: string;
  readonly openDepth?: number;
  readonly action?: (path: readonly string[], value: unknown) => ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="overflow-x-auto rounded-md border border-console-border bg-console-panel p-2 font-mono text-xs leading-5"
    >
      <Node value={value} path={[]} depth={0} openDepth={openDepth} action={action} />
    </div>
  );
}

function Node({
  name,
  value,
  path,
  depth,
  openDepth,
  action,
}: {
  readonly name?: string;
  readonly value: unknown;
  readonly path: readonly string[];
  readonly depth: number;
  readonly openDepth: number;
  readonly action: ((path: readonly string[], value: unknown) => ReactNode) | undefined;
}) {
  const key =
    name === undefined ? null : (
      <span className="text-console-muted">{JSON.stringify(name)}: </span>
    );
  if (value !== null && typeof value === "object") {
    const entries = Array.isArray(value)
      ? value.map((v, i) => [String(i), v] as const)
      : Object.entries(value as Record<string, unknown>);
    const [open, close] = Array.isArray(value) ? ["[", "]"] : ["{", "}"];
    if (entries.length === 0)
      return (
        <div>
          {key}
          {open}
          {close}
        </div>
      );
    return (
      <details open={depth < openDepth}>
        <summary className="cursor-pointer">
          {key}
          {open}
          <span className="text-console-muted">
            {" "}
            {entries.length} {entries.length === 1 ? "item" : "items"}
          </span>
        </summary>
        <div className="border-l border-console-border pl-4">
          {entries.map(([k, v]) => (
            <Node
              key={k}
              {...(Array.isArray(value) ? {} : { name: k })}
              value={v}
              path={[...path, k]}
              depth={depth + 1}
              openDepth={openDepth}
              action={action}
            />
          ))}
        </div>
        <div>{close}</div>
      </details>
    );
  }
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 break-all">
      <span>
        {key}
        <span>{JSON.stringify(value) ?? "null"}</span>
      </span>
      {action?.(path, value)}
    </div>
  );
}
