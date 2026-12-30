-- KOBE-1167 (ask_user, spec docs/specs/ask-user.md AU-1): row security for 0337_agent_questions.
-- Custom, so db:rebase keeps this SQL as written. ENABLE + FORCE RLS and the canonical team
-- policy on kobe.team_id (set by withTeam()). No break_glass_read policy, as for mcp_elicitations:
-- the conversation shows the card and its answers from the run's events. The table is new and
-- empty: nothing is backfilled.
ALTER TABLE "agent_questions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent_questions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "agent_questions"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);
