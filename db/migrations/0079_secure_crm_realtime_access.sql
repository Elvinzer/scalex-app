CREATE OR REPLACE FUNCTION public.crm_pipeline_realtime_access(business_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.businesses AS business
    WHERE business.id = business_id
      AND business.crm_enabled = true
      AND public.business_billing_active(business.id)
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
  );
$$;

REVOKE ALL ON FUNCTION public.crm_pipeline_realtime_access(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_pipeline_realtime_access(uuid) TO authenticated;

DROP POLICY crm_pipeline_broadcast_view ON realtime.messages;

CREATE POLICY crm_pipeline_broadcast_view
ON realtime.messages
FOR SELECT
TO authenticated
USING (
  extension = 'broadcast'
  AND public.crm_pipeline_realtime_access(
    CASE
      WHEN realtime.topic() ~ '^crm-pipeline:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        THEN substring(realtime.topic() FROM '^crm-pipeline:([0-9a-fA-F-]{36})$')::uuid
      ELSE NULL
    END
  )
);
