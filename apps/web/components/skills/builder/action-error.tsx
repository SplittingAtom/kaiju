"use client";

import { useEffect, useRef } from "react";
import type { ApiError } from "../../../lib/api/client";

/**
 * Why an action next to it failed (KOBE-963 review L6): shown right by the button that failed and
 * focused, so a keyboard or screen reader user lands on it.
 */
export function ActionError({ error }: { readonly error: ApiError }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => ref.current?.focus(), [error]);
  return (
    <p ref={ref} role="alert" tabIndex={-1} className="m-0 mt-1 text-sm text-console-danger">
      {error.message}
    </p>
  );
}

/** Edits not yet written: Undo and Restore wait for them (review H1). */
export const unsaved = (status: string) => status === "pending" || status === "saving";
