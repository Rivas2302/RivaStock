-- Show the operator's display name in the omnichannel inbox.
CREATE OR REPLACE FUNCTION public.omni_operators()
RETURNS TABLE(uid uuid, label text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH owner AS (SELECT omni_owner_for('read') AS uid)
  SELECT o.uid, coalesce(nullif(btrim(p.display_name),''),'Propietario')::text
    FROM owner o LEFT JOIN profiles p ON p.id=o.uid WHERE o.uid IS NOT NULL
  UNION ALL
  SELECT c.user_uid, coalesce(nullif(btrim(p.display_name),''),nullif(u.email,''),'Colaborador')::text
    FROM collaborators c JOIN auth.users u ON u.id=c.user_uid
    LEFT JOIN profiles p ON p.id=c.user_uid
    WHERE c.owner_uid=(SELECT uid FROM owner) AND c.revoked_at IS NULL;
$$;
