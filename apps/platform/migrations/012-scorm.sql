CREATE TABLE scorm_settings (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id),
  origins jsonb NOT NULL DEFAULT '[]'::jsonb,
  revision integer NOT NULL DEFAULT 1
);
CREATE TABLE scorm_packages (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  lab_revision_id uuid NOT NULL,
  lms_origin text NOT NULL,
  mastery integer NOT NULL CHECK(mastery BETWEEN 0 AND 100),
  enabled boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,id),
  FOREIGN KEY(tenant_id,assignment_id) REFERENCES assignments(tenant_id,id),
  FOREIGN KEY(tenant_id,lab_revision_id) REFERENCES lab_revisions(tenant_id,id),
  FOREIGN KEY(tenant_id,created_by) REFERENCES memberships(tenant_id,user_id)
);
CREATE INDEX scorm_assignment ON scorm_packages(tenant_id,assignment_id,created_at);
CREATE TABLE scorm_launches (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  package_id uuid NOT NULL,
  user_id uuid NOT NULL,
  nonce_hash text NOT NULL CHECK(nonce_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,id),
  UNIQUE(tenant_id,package_id,nonce_hash),
  FOREIGN KEY(tenant_id,package_id) REFERENCES scorm_packages(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES memberships(tenant_id,user_id)
);
DO $policy$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['scorm_settings','scorm_packages','scorm_launches'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tab);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tab);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id=request_tenant()) WITH CHECK (tenant_id=request_tenant())',tab);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE ON %I TO netforge_app',tab);
  END LOOP;
END
$policy$;
GRANT DELETE ON scorm_launches TO netforge_app;
