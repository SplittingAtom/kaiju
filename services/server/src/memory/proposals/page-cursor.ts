import { makeCursorCodec, sql } from "@kaiju/db";
import { z } from "zod";
import { invalid } from "../items/errors.js";

/**
 * Keyset paging of the proposal lists (KOBE-667): Workspace proposals (KOBE-397) and Site
 * proposals (KOBE-403). The cursor is the last row's creation time (µs) and id, opaque to
 * clients, so rows added while someone pages never repeat or shift a page.
 */

/** Longest `cursor` a proposal list accepts. */
export const PROPOSAL_CURSOR_MAX = 512;

export const proposalCursorSchema = z.string().min(1).max(PROPOSAL_CURSOR_MAX);

const codec = makeCursorCodec(
  z.object({ us: z.string().regex(/^\d{1,20}$/), id: z.string().regex(/^[0-9a-f-]{36}$/) }),
);

/** The creation stamp of alias `p` in µs, as the cursor holds it. */
export const createdStamp = sql`floor(extract(epoch FROM p.created_at) * 1000000)::bigint`;

/** ` AND (stamp, id) > / < cursor`, or nothing without a cursor; an unknown cursor is a 400. */
export function afterCursor(
  cursor: string | undefined,
  ascending: boolean,
): ReturnType<typeof sql> {
  if (cursor === undefined) return sql``;
  const at = codec.decode(cursor);
  if (!at) throw invalid("cursor is not one this list returned.");
  return ascending
    ? sql` AND (${createdStamp}, p.id) > (${at.us}::bigint, ${at.id}::uuid)`
    : sql` AND (${createdStamp}, p.id) < (${at.us}::bigint, ${at.id}::uuid)`;
}

/** One page of `limit` from `limit + 1` rows read, and the cursor to the next (null: last). */
export function pageOf<R extends { readonly id: string; readonly stamp: string }>(
  rows: readonly R[],
  limit: number,
): { readonly page: R[]; readonly nextCursor: string | null } {
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    page,
    nextCursor: rows.length > limit && last ? codec.encode({ us: last.stamp, id: last.id }) : null,
  };
}
