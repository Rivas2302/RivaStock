BEGIN;

-- Product SELECT policies consult these membership columns as the caller.
-- Collaborator RLS limits rows to the owner or the collaborator themselves.
GRANT SELECT (user_uid, owner_uid, revoked_at) ON public.collaborators TO authenticated;

COMMIT;
