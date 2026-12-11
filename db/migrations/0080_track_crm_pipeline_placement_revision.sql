CREATE OR REPLACE FUNCTION public.crm_reset_pipeline_column_on_stage_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF OLD.crm_stage IS DISTINCT FROM NEW.crm_stage THEN
    NEW.pipeline_column_id := NULL;
  END IF;

  IF OLD.crm_stage IS DISTINCT FROM NEW.crm_stage
    OR OLD.pipeline_column_id IS DISTINCT FROM NEW.pipeline_column_id
    OR OLD.crm_outcome IS DISTINCT FROM NEW.crm_outcome THEN
    NEW.pipeline_placement_revision := OLD.pipeline_placement_revision + 1;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER crm_reset_pipeline_column_on_stage_change ON public.leads;
CREATE TRIGGER crm_reset_pipeline_column_on_stage_change
BEFORE UPDATE OF crm_stage, pipeline_column_id, crm_outcome ON public.leads
FOR EACH ROW EXECUTE FUNCTION public.crm_reset_pipeline_column_on_stage_change();
