-- The sole pre-membership lookup exposes only the row identified by an unguessable token hash.
-- Its caller still needs an authenticated session, and acceptance locks and revalidates the row.
CREATE FUNCTION invitation_by_hash(lookup_hash text)
RETURNS TABLE(tenant_id uuid,id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public
AS $$ SELECT i.tenant_id,i.id FROM public.invitations i WHERE i.token_hash=lookup_hash $$;
REVOKE ALL ON FUNCTION invitation_by_hash(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION invitation_by_hash(text) TO netforge_app;
