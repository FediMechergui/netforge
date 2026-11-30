CREATE TABLE roster_import_previews (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  class_id uuid NOT NULL,
  created_by uuid NOT NULL,
  snapshot_hash text NOT NULL CHECK(snapshot_hash ~ '^[0-9a-f]{64}$'),
  members jsonb NOT NULL CHECK(octet_length(members::text)<=4194304),
  expires_at timestamptz NOT NULL,
  applied_at timestamptz,
  PRIMARY KEY(tenant_id,id),
  FOREIGN KEY(tenant_id,class_id) REFERENCES classes(tenant_id,id),
  FOREIGN KEY(tenant_id,created_by) REFERENCES memberships(tenant_id,user_id)
);
CREATE INDEX roster_import_expiry ON roster_import_previews(expires_at);
ALTER TABLE roster_import_previews ENABLE ROW LEVEL SECURITY;
ALTER TABLE roster_import_previews FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON roster_import_previews USING(tenant_id=request_tenant()) WITH CHECK(tenant_id=request_tenant());
GRANT SELECT,INSERT,UPDATE,DELETE ON roster_import_previews TO netforge_app;
