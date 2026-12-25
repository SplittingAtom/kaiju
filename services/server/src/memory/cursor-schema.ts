import { z } from "zod";

/**
 * The keyset position of a memory list (items, KOBE-378; proposals, KOBE-667): the last row's
 * stamp in µs and its id. Strict (KOBE-1102, review CR-12): the query casts them to `bigint` and
 * `uuid`, so anything those casts would refuse is refused here and answers 400, not 500. 18 digits
 * stay inside `bigint` (and reach past the year 30000 in µs). Local to memory for now: KOBE-1108
 * unifies the cursor codecs.
 */
export const stampIdCursorSchema = z.object({
  us: z.string().regex(/^\d{1,18}$/),
  id: z.uuid(),
});
