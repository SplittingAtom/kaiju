"use client";

/**
 * A revert or a restored file started in the History tab, for the page around it (KOBE-1214): the
 * member may have left the tab before the answer. What went through is read again by whichever tab
 * shows; what failed is said on the page, until the member dismisses it.
 */
import { useMemo, useState, type ReactNode } from "react";
import type { ApiError } from "../../lib/api/client";
import { ErrorNotice } from "../admin/error-notice";
import { Button } from "../ui/console";

export interface HistoryChanges {
  /** Goes up with each change: what shows the files or the versions reads again. */
  readonly version: number;
  changed(): void;
  /** It failed, and the view that would say so is gone. */
  failedAway(error: ApiError): void;
  /** For the page, above its tabs. */
  readonly notice: ReactNode;
}

export function useHistoryChanges(): HistoryChanges {
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<ApiError | null>(null);
  return useMemo(
    () => ({
      version,
      changed: () => {
        setVersion((n) => n + 1);
        setError(null);
      },
      failedAway: setError,
      notice: error && (
        <ErrorNotice
          error={error}
          actions={
            <Button size="sm" onClick={() => setError(null)}>
              Dismiss
            </Button>
          }
        />
      ),
    }),
    [version, error],
  );
}
