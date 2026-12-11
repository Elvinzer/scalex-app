ALTER TABLE "crm_pipeline_configs" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "pipeline_placement_revision" integer DEFAULT 1 NOT NULL;