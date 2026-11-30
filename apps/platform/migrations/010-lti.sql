CREATE TABLE lti_registrations (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK(length(name) BETWEEN 1 AND 160),
  issuer text NOT NULL CHECK(length(issuer) BETWEEN 1 AND 2048),
  client_id text NOT NULL CHECK(length(client_id) BETWEEN 1 AND 255),
  deployment_id text NOT NULL CHECK(length(deployment_id) BETWEEN 1 AND 255),
  authorization_url text NOT NULL,
  jwks_url text NOT NULL,
  token_url text NOT NULL,
  service_origins jsonb NOT NULL,
  provision_instructors boolean NOT NULL DEFAULT false,
  enabled boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(issuer,client_id,deployment_id),
  UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,created_by) REFERENCES memberships(tenant_id,user_id)
);
CREATE TABLE lti_states (
  state_hash text PRIMARY KEY CHECK(state_hash ~ '^[0-9a-f]{64}$'),
  registration_id uuid NOT NULL REFERENCES lti_registrations(id),
  registration_revision integer NOT NULL,
  browser_hash text NOT NULL CHECK(browser_hash ~ '^[0-9a-f]{64}$'),
  nonce text NOT NULL,
  target_uri text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);
CREATE INDEX lti_states_expiry ON lti_states(expires_at);
CREATE TABLE lti_signing_keys (
  kid text PRIMARY KEY,
  private_jwk jsonb NOT NULL,
  public_jwk jsonb NOT NULL,
  signing_from timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE lti_contexts (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  registration_id uuid NOT NULL,
  external_id text NOT NULL CHECK(length(external_id) BETWEEN 1 AND 255),
  class_id uuid NOT NULL,
  names_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,id),
  UNIQUE(tenant_id,registration_id,external_id),
  UNIQUE(tenant_id,class_id),
  FOREIGN KEY(tenant_id,registration_id) REFERENCES lti_registrations(tenant_id,id),
  FOREIGN KEY(tenant_id,class_id) REFERENCES classes(tenant_id,id)
);
CREATE TABLE lti_identities (
  tenant_id uuid NOT NULL,
  registration_id uuid NOT NULL,
  subject text NOT NULL CHECK(length(subject) BETWEEN 1 AND 255),
  user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,registration_id,subject),
  UNIQUE(tenant_id,registration_id,user_id),
  FOREIGN KEY(tenant_id,registration_id) REFERENCES lti_registrations(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES memberships(tenant_id,user_id)
);
CREATE TABLE lti_resources (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  context_id uuid NOT NULL,
  external_id text NOT NULL CHECK(length(external_id) BETWEEN 1 AND 255),
  assignment_id uuid NOT NULL,
  lineitem_url text,
  scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
  automatic_grades boolean NOT NULL DEFAULT false,
  sync_by uuid,
  sync_after uuid,
  next_sync_at timestamptz NOT NULL DEFAULT now(),
  sync_lease uuid,
  sync_lease_until timestamptz,
  sync_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,id),
  UNIQUE(tenant_id,context_id,external_id),
  FOREIGN KEY(tenant_id,context_id) REFERENCES lti_contexts(tenant_id,id),
  FOREIGN KEY(tenant_id,assignment_id) REFERENCES assignments(tenant_id,id),
  FOREIGN KEY(tenant_id,sync_by) REFERENCES memberships(tenant_id,user_id)
);
CREATE TABLE lti_launches (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  context_id uuid NOT NULL,
  user_id uuid NOT NULL,
  message_type text NOT NULL CHECK(message_type IN ('LtiResourceLinkRequest','LtiDeepLinkingRequest')),
  assignment_id uuid,
  deep_link jsonb,
  expires_at timestamptz NOT NULL,
  completed_at timestamptz,
  PRIMARY KEY(tenant_id,id),
  FOREIGN KEY(tenant_id,context_id) REFERENCES lti_contexts(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,assignment_id) REFERENCES assignments(tenant_id,id)
);
CREATE TABLE lti_roster_previews (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  context_id uuid NOT NULL,
  created_by uuid NOT NULL,
  snapshot_hash text NOT NULL CHECK(snapshot_hash ~ '^[0-9a-f]{64}$'),
  members jsonb NOT NULL CHECK(octet_length(members::text)<=4194304),
  expires_at timestamptz NOT NULL,
  applied_at timestamptz,
  PRIMARY KEY(tenant_id,id),
  FOREIGN KEY(tenant_id,context_id) REFERENCES lti_contexts(tenant_id,id),
  FOREIGN KEY(tenant_id,created_by) REFERENCES memberships(tenant_id,user_id)
);
CREATE TABLE lti_grade_deliveries (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  resource_id uuid NOT NULL,
  user_id uuid NOT NULL,
  created_by uuid NOT NULL,
  fingerprint text NOT NULL CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
  lineitem_url text NOT NULL,
  score_time timestamptz NOT NULL,
  payload jsonb NOT NULL CHECK(octet_length(payload::text)<4096),
  status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','leased','delivered','failed','superseded')),
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  lease_until timestamptz,
  last_error text,
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,id),
  UNIQUE(tenant_id,resource_id,user_id,score_time),
  FOREIGN KEY(tenant_id,resource_id) REFERENCES lti_resources(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,created_by) REFERENCES memberships(tenant_id,user_id)
);
CREATE INDEX lti_grades_available ON lti_grade_deliveries(status,available_at,created_at);
CREATE UNIQUE INDEX lti_grade_stream_lease ON lti_grade_deliveries(tenant_id,resource_id,user_id) WHERE status='leased';
DO $policy$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['lti_registrations','lti_contexts','lti_identities','lti_resources','lti_launches','lti_roster_previews','lti_grade_deliveries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tab);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tab);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id=request_tenant()) WITH CHECK (tenant_id=request_tenant())',tab);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE ON %I TO netforge_app',tab);
  END LOOP;
END
$policy$;
GRANT SELECT,INSERT,UPDATE,DELETE ON lti_states TO netforge_app;
GRANT SELECT,INSERT ON lti_signing_keys TO netforge_app;
GRANT DELETE ON lti_roster_previews TO netforge_app;
-- Public login reads only the administrator-registered configuration by unguessable registration ID.
-- No secret signing keys, identities or learning records are exposed through this function.
CREATE FUNCTION lti_registration(registration uuid) RETURNS SETOF lti_registrations
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT * FROM public.lti_registrations WHERE id=registration AND enabled
$$;
REVOKE ALL ON FUNCTION lti_registration(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lti_registration(uuid) TO netforge_app;

-- Background jobs receive one leased item. Ordinary HTTP handlers still use tenant RLS and class authorization.
CREATE FUNCTION claim_lti_grade(token uuid) RETURNS SETOF lti_grade_deliveries
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  UPDATE public.lti_grade_deliveries SET status='failed',last_error='retry_limit',lease_token=NULL,lease_until=NULL
    WHERE status='leased' AND lease_until<now() AND attempts>=5;
  RETURN QUERY WITH candidate AS (
    SELECT d.tenant_id,d.id FROM public.lti_grade_deliveries d
    WHERE ((d.status='queued' AND d.available_at<=now()) OR (d.status='leased' AND d.lease_until<now())) AND d.attempts<5
      AND NOT EXISTS(SELECT 1 FROM public.lti_grade_deliveries active WHERE active.tenant_id=d.tenant_id AND active.resource_id=d.resource_id AND active.user_id=d.user_id AND active.status='leased' AND active.lease_until>now())
    ORDER BY d.score_time,d.created_at,d.id LIMIT 1 FOR UPDATE OF d SKIP LOCKED
  ) UPDATE public.lti_grade_deliveries d SET status='leased',attempts=d.attempts+1,lease_token=token,lease_until=now()+interval '45 seconds'
    FROM candidate c WHERE d.tenant_id=c.tenant_id AND d.id=c.id RETURNING d.*;
EXCEPTION WHEN unique_violation THEN RETURN;
END $$;
CREATE FUNCTION claim_lti_sync(token uuid) RETURNS SETOF lti_resources
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  WITH candidate AS (
    SELECT tenant_id,id FROM public.lti_resources WHERE automatic_grades AND next_sync_at<=now() AND (sync_lease_until IS NULL OR sync_lease_until<now())
    ORDER BY next_sync_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
  ) UPDATE public.lti_resources r SET sync_lease=token,sync_lease_until=now()+interval '45 seconds'
    FROM candidate c WHERE r.tenant_id=c.tenant_id AND r.id=c.id RETURNING r.*
$$;
REVOKE ALL ON FUNCTION claim_lti_grade(uuid),claim_lti_sync(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_lti_grade(uuid),claim_lti_sync(uuid) TO netforge_app;
