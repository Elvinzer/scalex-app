CREATE TABLE "mcp_oauth_grants" (
	"user_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"resource" text NOT NULL,
	"code_hash" text,
	"code_challenge" text,
	"code_expires_at" timestamp with time zone,
	"access_hash" text,
	"access_expires_at" timestamp with time zone,
	"refresh_hash" text,
	"grant_expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "mcp_oauth_grants_user_id_resource_pk" PRIMARY KEY("user_id","resource"),
	CONSTRAINT "mcp_oauth_grants_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "mcp_oauth_grants_access_hash_unique" UNIQUE("access_hash"),
	CONSTRAINT "mcp_oauth_grants_refresh_hash_unique" UNIQUE("refresh_hash")
);
--> statement-breakpoint
ALTER TABLE "mcp_oauth_grants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mcp_oauth_grants" ADD CONSTRAINT "mcp_oauth_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_oauth_grants" ADD CONSTRAINT "mcp_oauth_grants_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_oauth_grants_business_id_idx" ON "mcp_oauth_grants" USING btree ("business_id");