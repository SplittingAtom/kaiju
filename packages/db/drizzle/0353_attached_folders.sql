CREATE TABLE "project_attached_folders" (
	"team_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"folder_id" uuid NOT NULL,
	"attached_by" uuid,
	"attached_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_attached_folders_team_id_project_id_folder_id_pk" PRIMARY KEY("team_id","project_id","folder_id"),
	CONSTRAINT "project_attached_folders_other" CHECK ("project_attached_folders"."project_id" <> "project_attached_folders"."folder_id")
);
--> statement-breakpoint
CREATE TABLE "thread_attached_folders" (
	"team_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"folder_id" uuid NOT NULL,
	"source" text DEFAULT 'owner' NOT NULL,
	"attached_by" uuid,
	"attached_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "thread_attached_folders_team_id_thread_id_folder_id_pk" PRIMARY KEY("team_id","thread_id","folder_id"),
	CONSTRAINT "thread_attached_folders_source" CHECK ("thread_attached_folders"."source" IN ('owner', 'marked'))
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "attach_to_new" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "project_attached_folders" ADD CONSTRAINT "project_attached_folders_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_attached_folders" ADD CONSTRAINT "project_attached_folders_attached_by_users_id_fk" FOREIGN KEY ("attached_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_attached_folders" ADD CONSTRAINT "project_attached_folders_project_fk" FOREIGN KEY ("team_id","project_id") REFERENCES "public"."projects"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_attached_folders" ADD CONSTRAINT "project_attached_folders_folder_fk" FOREIGN KEY ("team_id","folder_id") REFERENCES "public"."projects"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_attached_folders" ADD CONSTRAINT "thread_attached_folders_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_attached_folders" ADD CONSTRAINT "thread_attached_folders_attached_by_users_id_fk" FOREIGN KEY ("attached_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_attached_folders" ADD CONSTRAINT "thread_attached_folders_thread_fk" FOREIGN KEY ("team_id","thread_id") REFERENCES "public"."threads"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_attached_folders" ADD CONSTRAINT "thread_attached_folders_folder_fk" FOREIGN KEY ("team_id","folder_id") REFERENCES "public"."projects"("team_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_attached_folders_folder_idx" ON "project_attached_folders" USING btree ("team_id","folder_id");--> statement-breakpoint
CREATE INDEX "thread_attached_folders_folder_idx" ON "thread_attached_folders" USING btree ("team_id","folder_id");--> statement-breakpoint
CREATE INDEX "projects_attach_to_new_idx" ON "projects" USING btree ("team_id") WHERE "projects"."attach_to_new";--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_attach_to_new" CHECK (NOT "projects"."attach_to_new" OR ("projects"."kind" = 'folder' AND "projects"."archived_at" IS NULL));