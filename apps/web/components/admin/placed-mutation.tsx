"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiResult } from "../../lib/api/client";
import { ErrorNotice } from "./error-notice";
import { useMutation, type Mutation } from "./use-resource";
import { Notice } from "../ui/console";

/**
 * One page's changes, each answered where it was made (KOBE-995): a refusal shows beside the
 * button that failed, not at the top of the page, so a click never looks like it did nothing.
 * Like `useMutation`, one change runs at a time (`pending` holds every button of the page).
 */
export interface PlacedMutation extends Mutation {
  /** Where the last change was made: the `place` its outcome shows at. */
  readonly place: string | null;
  /** Runs a change made at `place`; true on success. */
  readonly runAt: <T>(
    place: string,
    change: () => Promise<ApiResult<T>>,
    onSuccess?: (data: T) => string | null | undefined,
  ) => Promise<boolean>;
}

export function usePlacedMutation(): PlacedMutation {
  const mutation = useMutation();
  const [place, setPlace] = useState<string | null>(null);
  const { run } = mutation;
  const runAt = useCallback(
    <T,>(
      at: string,
      change: () => Promise<ApiResult<T>>,
      onSuccess?: (data: T) => string | null | undefined,
    ) => {
      setPlace(at);
      return run(change, onSuccess);
    },
    [run],
  );
  return { ...mutation, place, runAt };
}

/**
 * The outcome of a change made at `place`: its refusal, which takes focus (keyboard and screen
 * reader users land on it), or its success notice, announced politely. The status region is on
 * the page from the start, so the notice is announced when it appears.
 */
export function PlacedStatus({
  mutation,
  place,
}: {
  readonly mutation: PlacedMutation;
  readonly place: string;
}) {
  const here = mutation.place === place;
  const error = here ? mutation.error : null;
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) box.current?.focus();
  }, [error]);
  return (
    <>
      {error && (
        <div ref={box} tabIndex={-1} className="focus:outline-none">
          <ErrorNotice error={error} />
        </div>
      )}
      <div role="status">
        {here && mutation.notice && <Notice tone="success">{mutation.notice}</Notice>}
      </div>
    </>
  );
}
