import { pgTable, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth.js";

// Agent builder AGB-7 (KOBE-1036, spec docs/specs/agent-builder.md 5.13, 6.1 last row, AB-17):
// when the server last offered a member to build an agent from their own memory, and whether they
// turned the offer off. Site-wide per user (the weekly cap is site-wide per member, 5.13): no team
// data, no team keys, and no memory text, only two timestamps. The server confines every read and
// write to the signed-in member's own row (`agents/suggestions/state.ts`).

/** At most one offer per member in this many days, across all their Workspaces (AB-17). */
export const AGENT_SUGGESTION_INTERVAL_DAYS = 7;

/**
 * Site-wide (†): one row per member once they were first offered or changed the switch.
 * `last_offered_at` is the weekly throttle; `opted_out_at` set = Don't suggest again (cleared by
 * the Suggest agents from my memory switch in My memory). Users are never deleted (NO ACTION).
 */
export const agentSuggestionState = pgTable("agent_suggestion_state", {
  userId: uuid()
    .primaryKey()
    .references(() => users.id),
  lastOfferedAt: timestamp({ withTimezone: true }),
  optedOutAt: timestamp({ withTimezone: true }),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
