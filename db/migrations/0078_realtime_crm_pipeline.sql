CREATE OR REPLACE FUNCTION public.notify_crm_pipeline_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, realtime
AS $$
DECLARE
  changed_account_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    changed_account_id := OLD.account_id;
  ELSE
    changed_account_id := NEW.account_id;
  END IF;

  PERFORM realtime.send(
    '{"source":"database"}'::jsonb,
    'crm_changed',
    'crm-pipeline:' || changed_account_id::text,
    true
  );

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_crm_pipeline_change() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER leads_crm_pipeline_broadcast
AFTER INSERT OR UPDATE OR DELETE ON public.leads
FOR EACH ROW EXECUTE FUNCTION public.notify_crm_pipeline_change();

CREATE TRIGGER crm_pipeline_configs_broadcast
AFTER INSERT OR UPDATE OR DELETE ON public.crm_pipeline_configs
FOR EACH ROW EXECUTE FUNCTION public.notify_crm_pipeline_change();

CREATE POLICY crm_pipeline_broadcast_view
ON realtime.messages
FOR SELECT
TO authenticated
USING (
  extension = 'broadcast'
  AND EXISTS (
    SELECT 1
    FROM public.businesses AS business
    WHERE business.id::text = substring(realtime.topic() FROM '^crm-pipeline:([0-9a-fA-F-]{36})$')
      AND business.crm_enabled = true
      AND (
        business.owner_user_id = (SELECT auth.uid())
        OR EXISTS (
          SELECT 1
          FROM public.team_members AS member
          JOIN public.team_member_roles AS member_role ON member_role.team_member_id = member.id
          JOIN public.team_roles AS role ON role.id = member_role.role_id AND role.account_id = business.id
          WHERE member.account_id = business.id
            AND member.member_user_id = (SELECT auth.uid())
            AND member.status = 'active'
            AND role.permissions @> '["crm:view"]'::jsonb
        )
      )
  )
);
