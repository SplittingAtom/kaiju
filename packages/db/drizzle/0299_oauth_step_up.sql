ALTER TABLE "connector_grants" ADD COLUMN "step_up_scope" text;--> statement-breakpoint
ALTER TABLE "member_connector_credentials" ADD COLUMN "step_up_scope" text;--> statement-breakpoint
ALTER TABLE "connector_grants" ADD CONSTRAINT "connector_grants_step_up_scope" CHECK (char_length("connector_grants"."step_up_scope") <= 2048);--> statement-breakpoint
ALTER TABLE "member_connector_credentials" ADD CONSTRAINT "member_connector_credentials_step_up_scope" CHECK (char_length("member_connector_credentials"."step_up_scope") <= 2048);