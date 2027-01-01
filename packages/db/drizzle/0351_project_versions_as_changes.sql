-- kobe:hand-written
-- (db:rebase keeps this SQL and its snapshot and only renumbers it: never regenerate it.)
-- KOBE-1199 (Shared Folders SV7, §9): a project's versions stored as changes. project_tree_entries
-- held the whole tree of every commit; it now holds one row per content a path had, with the range
-- of commit seqs it was there for (from_seq inclusive, until_seq exclusive, null = in the head).
-- Every commit's tree is the same before and after: the rows whose range holds its seq.
--
-- The rows are rewritten into a new table that takes the old one's name, rather than thinned out
-- in place: no row of history is deleted one by one, so the legal-hold guard (0200) is not in the
-- way of an upgrade of a held workspace, whose history is all kept, and no dead rows stay behind.
-- Migrations run as the owner role with no `kobe.team_id` set, so FORCE ROW LEVEL SECURITY is
-- lifted from the tables read here (projects by the new foreign key's check) for this one
-- transaction, as 0201.
ALTER TABLE "projects" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "project_commits" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "project_tree_entries" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "project_tree_ranges" (
	"team_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"path" text NOT NULL,
	"from_seq" integer NOT NULL,
	"until_seq" integer,
	"sha256" text NOT NULL,
	"blob_ref" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"mime_type" text NOT NULL,
	"executable" boolean DEFAULT false NOT NULL
);--> statement-breakpoint
-- `n` counts a project's kept commits without gaps (pruning leaves gaps in seq). Consecutive
-- commits with the same file have the same n - row_number(): one range, which ends at the next
-- kept commit after its last one, or never when that is the head.
INSERT INTO "project_tree_ranges"
  ("team_id", "project_id", "path", "from_seq", "until_seq", "sha256", "blob_ref", "size_bytes", "mime_type", "executable")
WITH c AS (
  SELECT "team_id", "id", "project_id", "seq",
         row_number() OVER w AS n, lead("seq") OVER w AS next_seq
    FROM "project_commits"
  WINDOW w AS (PARTITION BY "team_id", "project_id" ORDER BY "seq")),
e AS (
  SELECT c."team_id", c."project_id", c."seq", c.next_seq,
         t."path", t."sha256", t."blob_ref", t."size_bytes", t."mime_type", t."executable",
         c.n - row_number() OVER (
           PARTITION BY c."team_id", c."project_id", t."path", t."sha256", t."blob_ref",
                        t."size_bytes", t."mime_type", t."executable"
           ORDER BY c.n) AS run
    FROM c JOIN "project_tree_entries" t ON t."team_id" = c."team_id" AND t."commit_id" = c."id")
SELECT "team_id", "project_id", "path", min("seq"),
       CASE WHEN bool_or(next_seq IS NULL) THEN NULL ELSE max(next_seq) END,
       "sha256", "blob_ref", "size_bytes", "mime_type", "executable"
  FROM e
 GROUP BY "team_id", "project_id", "path", "sha256", "blob_ref", "size_bytes", "mime_type",
          "executable", run;--> statement-breakpoint
DROP TABLE "project_tree_entries";--> statement-breakpoint
ALTER TABLE "project_tree_ranges" RENAME TO "project_tree_entries";--> statement-breakpoint
ALTER TABLE "project_tree_entries" ADD CONSTRAINT "project_tree_entries_team_id_project_id_path_from_seq_pk" PRIMARY KEY("team_id","project_id","path","from_seq");--> statement-breakpoint
ALTER TABLE "project_tree_entries" ADD CONSTRAINT "project_tree_entries_range" CHECK ("project_tree_entries"."from_seq" >= 1 AND ("project_tree_entries"."until_seq" IS NULL OR "project_tree_entries"."until_seq" > "project_tree_entries"."from_seq"));--> statement-breakpoint
ALTER TABLE "project_tree_entries" ADD CONSTRAINT "project_tree_entries_path" CHECK (char_length("project_tree_entries"."path") BETWEEN 1 AND 1024 AND "project_tree_entries"."path" !~ '(^/|//|/$|\\)' AND "project_tree_entries"."path" !~ '(^|/)\.\.?(/|$)');--> statement-breakpoint
ALTER TABLE "project_tree_entries" ADD CONSTRAINT "project_tree_entries_size" CHECK ("project_tree_entries"."size_bytes" BETWEEN 0 AND 52428800);--> statement-breakpoint
ALTER TABLE "project_tree_entries" ADD CONSTRAINT "project_tree_entries_sha256" CHECK ("project_tree_entries"."sha256" ~ '^[0-9a-f]{64}$');--> statement-breakpoint
ALTER TABLE "project_tree_entries" ADD CONSTRAINT "project_tree_entries_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_tree_entries" ADD CONSTRAINT "project_tree_entries_project_fk" FOREIGN KEY ("team_id","project_id") REFERENCES "public"."projects"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "project_tree_entries_current_unique" ON "project_tree_entries" USING btree ("team_id","project_id","path") WHERE "project_tree_entries"."until_seq" IS NULL;--> statement-breakpoint
CREATE INDEX "project_tree_entries_blob_ref_idx" ON "project_tree_entries" USING btree ("team_id","blob_ref");--> statement-breakpoint

-- A shared folder holds up to 1,000 files (§9); the server still refuses a project over 500.
ALTER TABLE "project_commits" DROP CONSTRAINT "project_commits_counts";--> statement-breakpoint
ALTER TABLE "project_commits" ADD CONSTRAINT "project_commits_counts" CHECK ("project_commits"."file_count" BETWEEN 0 AND 1000 AND "project_commits"."bytes" >= 0);--> statement-breakpoint

-- Team isolation and the legal-hold guard, exactly as 0200 had them on the old table.
ALTER TABLE "projects" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "project_commits" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "project_tree_entries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "project_tree_entries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "team_isolation" ON "project_tree_entries"
  USING ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid)
  WITH CHECK ("team_id" = NULLIF(current_setting('kobe.team_id', true), '')::uuid);--> statement-breakpoint
CREATE TRIGGER "project_tree_entries_legal_hold" AFTER DELETE ON "project_tree_entries"
  REFERENCING OLD TABLE AS gone
  FOR EACH STATEMENT EXECUTE FUNCTION "public"."project_history_legal_hold_guard"();--> statement-breakpoint
CREATE TRIGGER "project_tree_entries_legal_hold_truncate" BEFORE TRUNCATE ON "project_tree_entries"
  FOR EACH STATEMENT EXECUTE FUNCTION "public"."legal_hold_refuse_truncate"();
