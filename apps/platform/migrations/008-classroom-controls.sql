ALTER TABLE collaboration_rooms ADD COLUMN feedback jsonb CHECK(octet_length(feedback::text)<=1024);
ALTER TABLE workspaces ADD COLUMN server_required boolean NOT NULL DEFAULT false;
UPDATE workspaces w SET server_required=true WHERE runtime_digest IS NOT NULL OR EXISTS(SELECT 1 FROM collaboration_rooms r WHERE r.tenant_id=w.tenant_id AND r.workspace_id=w.id);
CREATE TABLE class_spotlights (
  tenant_id uuid NOT NULL,
  class_id uuid NOT NULL,
  workspace_id uuid,
  expires_at timestamptz NOT NULL,
  updated_by uuid NOT NULL,
  reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 2000),
  revision integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,class_id),
  FOREIGN KEY(tenant_id,class_id) REFERENCES classes(tenant_id,id),
  FOREIGN KEY(tenant_id,workspace_id) REFERENCES workspaces(tenant_id,id),
  FOREIGN KEY(tenant_id,updated_by) REFERENCES memberships(tenant_id,user_id)
);
CREATE TABLE classroom_actions (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  class_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  created_by uuid NOT NULL,
  session_hash text NOT NULL CHECK(session_hash ~ '^[0-9a-f]{64}$'),
  kind text NOT NULL CHECK(kind IN ('message','freeze','step','fault','topology')),
  reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 2000),
  payload jsonb NOT NULL CHECK(octet_length(payload::text)<=8388608),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,id),
  FOREIGN KEY(tenant_id,class_id) REFERENCES classes(tenant_id,id),
  FOREIGN KEY(tenant_id,assignment_id) REFERENCES assignments(tenant_id,id),
  FOREIGN KEY(tenant_id,created_by) REFERENCES memberships(tenant_id,user_id)
);
CREATE TABLE classroom_action_targets (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  action_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','leased','complete','failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
  lease_token uuid,
  lease_until timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  result jsonb CHECK(octet_length(result::text)<=8192),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,id),
  UNIQUE(tenant_id,action_id,workspace_id),
  FOREIGN KEY(tenant_id,action_id) REFERENCES classroom_actions(tenant_id,id),
  FOREIGN KEY(tenant_id,workspace_id) REFERENCES workspaces(tenant_id,id)
);
CREATE INDEX classroom_action_queue ON classroom_action_targets(next_attempt_at,updated_at) WHERE status IN ('queued','leased');
CREATE TABLE classroom_action_receipts (
  tenant_id uuid NOT NULL,id uuid NOT NULL,workspace_id uuid NOT NULL,sequence bigint NOT NULL,created_by uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,id),
  FOREIGN KEY(tenant_id,id) REFERENCES classroom_action_targets(tenant_id,id),
  FOREIGN KEY(tenant_id,workspace_id) REFERENCES workspaces(tenant_id,id),
  FOREIGN KEY(tenant_id,created_by) REFERENCES memberships(tenant_id,user_id)
);
DO $policy$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['class_spotlights','classroom_actions','classroom_action_targets','classroom_action_receipts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tab);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tab);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING(tenant_id=request_tenant()) WITH CHECK(tenant_id=request_tenant())',tab);
  END LOOP;
END $policy$;
GRANT SELECT,INSERT,UPDATE ON class_spotlights TO netforge_app;
GRANT SELECT,INSERT ON classroom_actions,classroom_action_targets,classroom_action_receipts TO netforge_app;

-- The queue account can claim and acknowledge bounded jobs, but cannot read school tables or artifacts.
CREATE FUNCTION claim_classroom_action() RETURNS TABLE (
  id uuid,tenant_id uuid,workspace_id uuid,action_id uuid,lease_token uuid,
  actor_id uuid,session_hash text,mfa boolean,display_name text,expires_at timestamptz,
  kind text,reason text,payload jsonb,receipt_sequence bigint
) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $function$
DECLARE picked public.classroom_action_targets;
BEGIN
  UPDATE public.classroom_action_targets t SET status='failed',lease_token=NULL,lease_until=NULL,
    result='{"code":"dispatch_expired","message":"The classroom action expired before it could finish."}'::jsonb,updated_at=now()
    FROM public.classroom_actions a WHERE a.tenant_id=t.tenant_id AND a.id=t.action_id AND t.status IN ('queued','leased')
      AND (a.created_at<now()-interval '15 minutes' OR (t.status='leased' AND t.lease_until<=now() AND t.attempts>=3));
  SELECT t.* INTO picked FROM public.classroom_action_targets t
    WHERE (t.status='queued' OR (t.status='leased' AND t.lease_until<=now())) AND t.next_attempt_at<=now() AND t.attempts<3
    ORDER BY t.next_attempt_at,t.updated_at,t.id FOR UPDATE SKIP LOCKED LIMIT 1;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE public.classroom_action_targets t SET status='leased',attempts=t.attempts+1,lease_token=gen_random_uuid(),lease_until=now()+interval '120 seconds',updated_at=now()
    WHERE t.tenant_id=picked.tenant_id AND t.id=picked.id RETURNING t.* INTO picked;
  RETURN QUERY SELECT picked.id,picked.tenant_id,picked.workspace_id,picked.action_id,picked.lease_token,
    a.created_by,a.session_hash,coalesce(s.mfa,false),u.display_name,coalesce(s.expires_at,now()-interval '1 second'),a.kind,a.reason,a.payload,r.sequence
    FROM public.classroom_actions a JOIN public.users u ON u.id=a.created_by LEFT JOIN public.sessions s ON s.token_hash=a.session_hash AND s.user_id=a.created_by
    LEFT JOIN public.classroom_action_receipts r ON r.tenant_id=picked.tenant_id AND r.id=picked.id
    WHERE a.tenant_id=picked.tenant_id AND a.id=picked.action_id;
END $function$;
CREATE FUNCTION finish_classroom_action(p_tenant uuid,p_id uuid,p_lease uuid,p_status text,p_result jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $function$
DECLARE affected integer;
BEGIN
  IF p_status NOT IN ('queued','complete','failed') OR octet_length(p_result::text)>8192 THEN RAISE EXCEPTION 'Invalid classroom action acknowledgement'; END IF;
  UPDATE public.classroom_action_targets SET status=p_status,result=p_result,lease_token=NULL,lease_until=NULL,
    attempts=CASE WHEN p_status='queued' THEN greatest(0,attempts-1) ELSE attempts END,
    next_attempt_at=CASE WHEN p_status='queued' THEN now()+interval '15 seconds' ELSE now() END,updated_at=now()
    WHERE tenant_id=p_tenant AND id=p_id AND status='leased' AND lease_token=p_lease AND lease_until>now();
  GET DIAGNOSTICS affected=ROW_COUNT;RETURN affected=1;
END $function$;
REVOKE ALL ON FUNCTION claim_classroom_action(),finish_classroom_action(uuid,uuid,uuid,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_classroom_action(),finish_classroom_action(uuid,uuid,uuid,text,jsonb) TO netforge_collaboration;
