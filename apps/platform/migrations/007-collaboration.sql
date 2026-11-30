ALTER TABLE workspaces ADD COLUMN runtime_digest text;
ALTER TABLE workspaces ADD COLUMN runtime_generation integer NOT NULL DEFAULT 0 CHECK(runtime_generation>=0);
ALTER TABLE workspaces ADD FOREIGN KEY(tenant_id,runtime_digest) REFERENCES artifacts(tenant_id,digest);
ALTER TABLE workspace_checkpoints ADD COLUMN runtime_digest text;
ALTER TABLE workspace_checkpoints ADD FOREIGN KEY(tenant_id,runtime_digest) REFERENCES artifacts(tenant_id,digest);
ALTER TABLE submissions ADD COLUMN runtime_digest text;
ALTER TABLE submissions ADD FOREIGN KEY(tenant_id,runtime_digest) REFERENCES artifacts(tenant_id,digest);

-- Runtime journals and scheduled instructor faults are private. Public workspace artifacts contain topology only.
-- Keeping the latest room state in one bounded row avoids an immutable file for every simulation clock tick.
CREATE TABLE collaboration_rooms (
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  epoch uuid NOT NULL,
  sequence bigint NOT NULL DEFAULT 0 CHECK(sequence BETWEEN 0 AND 9007199254740991),
  persisted_sequence bigint NOT NULL DEFAULT 0,
  base_digest text NOT NULL,
  base_runtime_digest text,
  base_generation integer NOT NULL DEFAULT 0,
  runtime jsonb NOT NULL CHECK(octet_length(runtime::text)<=25165824),
  document bytea NOT NULL CHECK(octet_length(document)<=4194304),
  lease_token uuid,
  lease_until timestamptz,
  connections integer NOT NULL DEFAULT 0 CHECK(connections BETWEEN 0 AND 100),
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,workspace_id),
  FOREIGN KEY(tenant_id,workspace_id) REFERENCES workspaces(tenant_id,id),
  FOREIGN KEY(tenant_id,base_digest) REFERENCES artifacts(tenant_id,digest),
  FOREIGN KEY(tenant_id,base_runtime_digest) REFERENCES artifacts(tenant_id,digest),
  FOREIGN KEY(tenant_id,updated_by) REFERENCES memberships(tenant_id,user_id)
);
CREATE TABLE collaboration_commands (
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  epoch uuid NOT NULL,
  id uuid NOT NULL,
  user_id uuid NOT NULL,
  sequence bigint NOT NULL,
  request_hash text NOT NULL,
  response jsonb NOT NULL CHECK(octet_length(response::text)<=1048576),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,workspace_id,epoch,id),
  FOREIGN KEY(tenant_id,workspace_id) REFERENCES workspaces(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES memberships(tenant_id,user_id)
);
CREATE INDEX room_command_history ON collaboration_commands(tenant_id,workspace_id,created_at);
CREATE TABLE workspace_device_assignments (
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  device_id text NOT NULL CHECK(length(device_id) BETWEEN 1 AND 1000),
  user_id uuid NOT NULL,
  assigned_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,workspace_id,device_id),
  FOREIGN KEY(tenant_id,workspace_id) REFERENCES workspaces(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,assigned_by) REFERENCES memberships(tenant_id,user_id)
);
DO $policy$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['collaboration_rooms','collaboration_commands','workspace_device_assignments'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tab);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tab);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING(tenant_id=request_tenant()) WITH CHECK(tenant_id=request_tenant())',tab);
  END LOOP;
END $policy$;
GRANT SELECT,INSERT,UPDATE ON collaboration_rooms TO netforge_app;
GRANT SELECT,INSERT,DELETE ON collaboration_commands TO netforge_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON workspace_device_assignments TO netforge_app;
