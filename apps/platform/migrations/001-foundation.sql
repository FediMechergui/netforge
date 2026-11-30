CREATE TABLE tenants (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  settings jsonb NOT NULL DEFAULT '{"analytics":true,"retentionDays":365,"requireMfa":false,"storageQuotaBytes":10737418240}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE users (
  id uuid PRIMARY KEY,
  issuer text NOT NULL,
  subject text NOT NULL,
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 160),
  email text,
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','disabled','deleted')),
  auth_version integer NOT NULL DEFAULT 1 CHECK (auth_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (issuer,subject)
);
CREATE TABLE memberships (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  role text NOT NULL CHECK (role IN ('student','instructor','administrator')),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','removed')),
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,user_id)
);
CREATE TABLE sessions (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid NOT NULL REFERENCES users(id),
  csrf_hash text NOT NULL CHECK (csrf_hash ~ '^[0-9a-f]{64}$'),
  auth_version integer NOT NULL,
  mfa boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  rotated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CHECK (expires_at > created_at)
);
CREATE INDEX sessions_user_active ON sessions(user_id) WHERE revoked_at IS NULL;
CREATE TABLE oidc_states (
  state_hash text PRIMARY KEY,
  nonce text NOT NULL,
  verifier text NOT NULL,
  issuer text NOT NULL,
  return_path text NOT NULL CHECK (return_path LIKE '/%' AND return_path NOT LIKE '//%'),
  browser_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);
CREATE TABLE classes (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 4000),
  owner_id uuid NOT NULL,
  archived boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,owner_id) REFERENCES memberships(tenant_id,user_id)
);
CREATE TABLE enrollments (
  tenant_id uuid NOT NULL,
  class_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('student','instructor')),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','removed')),
  external_id text,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,class_id,user_id),
  FOREIGN KEY (tenant_id,class_id) REFERENCES classes(tenant_id,id),
  FOREIGN KEY (tenant_id,user_id) REFERENCES memberships(tenant_id,user_id),
  UNIQUE (tenant_id,class_id,external_id)
);
CREATE TABLE invitations (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  class_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE,
  created_by uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('student','instructor')),
  expires_at timestamptz NOT NULL,
  max_uses integer NOT NULL DEFAULT 1 CHECK (max_uses BETWEEN 1 AND 500),
  uses integer NOT NULL DEFAULT 0 CHECK (uses >= 0),
  revoked_at timestamptz,
  PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,class_id) REFERENCES classes(tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES memberships(tenant_id,user_id)
);
CREATE TABLE invitation_acceptances (
  tenant_id uuid NOT NULL,
  invitation_id uuid NOT NULL,
  user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,invitation_id,user_id),
  FOREIGN KEY (tenant_id,invitation_id) REFERENCES invitations(tenant_id,id),
  FOREIGN KEY (tenant_id,user_id) REFERENCES memberships(tenant_id,user_id)
);
CREATE TABLE idempotency_keys (
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  route text NOT NULL,
  key text NOT NULL CHECK (length(key) BETWEEN 8 AND 160),
  request_hash text NOT NULL,
  response_status integer NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,user_id,route,key),
  FOREIGN KEY (tenant_id,user_id) REFERENCES memberships(tenant_id,user_id)
);
CREATE TABLE audit_events (
  tenant_id uuid NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY,
  actor_id uuid NOT NULL,
  action text NOT NULL CHECK (length(action) BETWEEN 1 AND 100),
  target text NOT NULL CHECK (length(target) <= 200),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES memberships(tenant_id,user_id)
);
CREATE INDEX audit_events_time ON audit_events(tenant_id,created_at,id);

CREATE FUNCTION request_tenant() RETURNS uuid LANGUAGE sql STABLE AS
  $$ SELECT nullif(current_setting('netforge.tenant_id',true),'')::uuid $$;
CREATE FUNCTION request_user() RETURNS uuid LANGUAGE sql STABLE AS
  $$ SELECT nullif(current_setting('netforge.user_id',true),'')::uuid $$;

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_membership ON tenants USING
  (id=request_tenant() OR EXISTS(SELECT 1 FROM memberships m WHERE m.tenant_id=id AND m.user_id=request_user() AND m.state='active'));
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY membership_scope ON memberships USING (tenant_id=request_tenant() OR user_id=request_user())
  WITH CHECK (tenant_id=request_tenant());

DO $policy$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['classes','enrollments','invitations','invitation_acceptances','idempotency_keys','audit_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tab);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tab);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id=request_tenant()) WITH CHECK (tenant_id=request_tenant())',tab);
  END LOOP;
END
$policy$;

GRANT SELECT,INSERT,UPDATE,DELETE ON users,sessions,oidc_states,tenants,memberships,classes,enrollments,invitations,invitation_acceptances,idempotency_keys TO netforge_app;
GRANT SELECT,INSERT ON audit_events TO netforge_app;
GRANT USAGE,SELECT ON SEQUENCE audit_events_id_seq TO netforge_app;
GRANT EXECUTE ON FUNCTION request_tenant(),request_user() TO netforge_app;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
