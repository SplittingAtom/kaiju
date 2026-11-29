ALTER TABLE "teams" ADD COLUMN "state" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "deletion_requested_by" uuid;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "deletion_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "deletion_reason" text;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "deletion_rule" text;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "deletion_approved_by" uuid;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "deletion_approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "deletion_self_approved" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "delete_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "deletion_confirmed_by" uuid;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "deletion_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "deletion_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "deletion_progress" jsonb;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "deletion_summary" jsonb;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_deletion_requested_by_users_id_fk" FOREIGN KEY ("deletion_requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_deletion_approved_by_users_id_fk" FOREIGN KEY ("deletion_approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_deletion_confirmed_by_users_id_fk" FOREIGN KEY ("deletion_confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_state" CHECK ("teams"."state" IN ('active', 'pending_deletion', 'deleting', 'deleted'));--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_deletion_rule" CHECK ("teams"."deletion_rule" IN ('two_admins', 'owner_only'));--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_deletion_reason" CHECK ("teams"."deletion_reason" IS NULL OR (btrim("teams"."deletion_reason") <> '' AND char_length("teams"."deletion_reason") <= 2000));