ALTER TYPE "public"."crm_event_type" ADD VALUE 'pipeline_column_changed' BEFORE 'outcome_changed';--> statement-breakpoint
CREATE TABLE "crm_pipeline_configs" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"config" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "crm_pipeline_configs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "pipeline_column_id" text;--> statement-breakpoint
ALTER TABLE "crm_pipeline_configs" ADD CONSTRAINT "crm_pipeline_configs_account_id_businesses_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "leads_account_pipeline_column_idx" ON "leads" USING btree ("account_id","pipeline_column_id");--> statement-breakpoint
-- Existing CRM writers can advance the commercial stage independently of the board.
CREATE FUNCTION public.crm_reset_pipeline_column_on_stage_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF OLD.crm_stage IS DISTINCT FROM NEW.crm_stage THEN
    NEW.pipeline_column_id := NULL;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER crm_reset_pipeline_column_on_stage_change
BEFORE UPDATE OF crm_stage ON public.leads
FOR EACH ROW EXECUTE FUNCTION public.crm_reset_pipeline_column_on_stage_change();
