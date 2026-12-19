-- KOBE-987 (MCP-5, MCP Tasks extension; decision TK-1): team isolation and the thread key for
-- connector_tasks (0301). Custom, so db:rebase keeps this SQL as written. The canonical policy,
-- as in 0001_team_rls.sql; the table is new and empty, so nothing is backfilled and FORCE RLS
-- needs no lifting. No break_glass_read policy and no legal-hold guard: a row holds ids, a state
-- and the connector's short status line, never a tool call's input or result.
-- Thread key: a task names its conversation while it exists; deleting the conversation clears
-- only thread_id, so the poller still sees the task, cancels it upstream and drops the row.
ALTER TABLE "connector_tasks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "connector_tasks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "connector_tasks"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "connector_tasks" ADD CONSTRAINT "connector_tasks_thread_fk"
  FOREIGN KEY ("team_id", "thread_id") REFERENCES "public"."threads"("team_id", "id")
  ON DELETE SET NULL ("thread_id");
