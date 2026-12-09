CREATE TABLE "member_connector_credentials" (
	"user_id" uuid NOT NULL,
	"connector_id" uuid NOT NULL,
	"kind" text DEFAULT 'api_key' NOT NULL,
	"sealed" text NOT NULL,
	"key_id" text NOT NULL,
	"hint" text NOT NULL,
	"url_sha256" text NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"refresh_lease_until" timestamp with time zone,
	"refresh_lease_owner" uuid,
	CONSTRAINT "member_connector_credentials_user_id_connector_id_pk" PRIMARY KEY("user_id","connector_id"),
	CONSTRAINT "member_connector_credentials_kind" CHECK ("member_connector_credentials"."kind" IN ('api_key', 'oauth')),
	CONSTRAINT "member_connector_credentials_sealed" CHECK ("member_connector_credentials"."sealed" ~ '^e1\.[A-Za-z0-9_.-]+$' AND char_length("member_connector_credentials"."sealed") <= 16384),
	CONSTRAINT "member_connector_credentials_key_id" CHECK (char_length("member_connector_credentials"."key_id") BETWEEN 1 AND 64),
	CONSTRAINT "member_connector_credentials_hint" CHECK (char_length("member_connector_credentials"."hint") <= 16),
	CONSTRAINT "member_connector_credentials_url_sha256" CHECK ("member_connector_credentials"."url_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "team_connectors" ADD COLUMN "member_site_credentials" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "member_connector_credentials" ADD CONSTRAINT "member_connector_credentials_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_connector_credentials" ADD CONSTRAINT "member_connector_credentials_connector_id_connectors_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."connectors"("id") ON DELETE cascade ON UPDATE no action;