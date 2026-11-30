CREATE TABLE artifacts (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  bytes bigint NOT NULL CHECK (bytes BETWEEN 1 AND 33554432),
  media_type text NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,digest),
  FOREIGN KEY (tenant_id,created_by) REFERENCES memberships(tenant_id,user_id)
);
CREATE TABLE labs (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  author_id uuid NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  draft jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,author_id) REFERENCES memberships(tenant_id,user_id),
  CHECK (octet_length(draft::text)<=8388608)
);
CREATE TABLE lab_revisions (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  lab_id uuid NOT NULL,
  number integer NOT NULL CHECK (number>0),
  title text NOT NULL,
  draft_revision integer NOT NULL,
  engine_build text NOT NULL CHECK (engine_build ~ '^[0-9a-f]{64}$'),
  private_digest text NOT NULL,
  public_digest text NOT NULL,
  validation jsonb NOT NULL,
  published_by uuid NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,lab_id,number),
  UNIQUE (tenant_id,lab_id,draft_revision,engine_build),
  FOREIGN KEY (tenant_id,lab_id) REFERENCES labs(tenant_id,id),
  FOREIGN KEY (tenant_id,private_digest) REFERENCES artifacts(tenant_id,digest),
  FOREIGN KEY (tenant_id,public_digest) REFERENCES artifacts(tenant_id,digest),
  FOREIGN KEY (tenant_id,published_by) REFERENCES memberships(tenant_id,user_id)
);
DO $policy$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['artifacts','labs','lab_revisions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tab);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tab);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id=request_tenant()) WITH CHECK (tenant_id=request_tenant())',tab);
  END LOOP;
END
$policy$;
GRANT SELECT,INSERT,UPDATE ON labs TO netforge_app;
GRANT SELECT,INSERT ON artifacts,lab_revisions TO netforge_app;
