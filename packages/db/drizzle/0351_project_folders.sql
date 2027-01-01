ALTER TABLE "projects" DROP CONSTRAINT "projects_kind";--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "save_mode" text DEFAULT 'review' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "edit_access" text DEFAULT 'chosen' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_save_mode" CHECK ("projects"."save_mode" IN ('direct', 'review'));--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_save_mode_kind" CHECK (("projects"."kind" <> 'folder' OR "projects"."save_mode" = 'direct') AND ("projects"."kind" <> 'repo' OR "projects"."save_mode" = 'review'));--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_edit_access" CHECK ("projects"."edit_access" IN ('contributors', 'chosen'));--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_edit_access_kind" CHECK ("projects"."kind" = 'folder' OR "projects"."edit_access" = 'chosen');--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_folder_plain" CHECK ("projects"."kind" <> 'folder' OR ("projects"."instructions" = '' AND "projects"."default_agent_id" IS NULL));--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_kind" CHECK ("projects"."kind" IN ('project', 'repo', 'folder'));