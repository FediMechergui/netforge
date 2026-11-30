CREATE TABLE workspace_checkpoints (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  created_by uuid NOT NULL,
  name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CHECK(length(description)<=2000),
  lab_revision_id uuid NOT NULL,
  engine_build text NOT NULL CHECK(engine_build ~ '^[0-9a-f]{64}$'),
  content_digest text NOT NULL,
  workspace_revision integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,id),
  FOREIGN KEY(tenant_id,workspace_id) REFERENCES workspaces(tenant_id,id),
  FOREIGN KEY(tenant_id,created_by) REFERENCES memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,lab_revision_id) REFERENCES lab_revisions(tenant_id,id),
  FOREIGN KEY(tenant_id,content_digest) REFERENCES artifacts(tenant_id,digest)
);
CREATE INDEX checkpoint_workspace ON workspace_checkpoints(tenant_id,workspace_id,id);
CREATE TABLE workspace_comments (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  author_id uuid NOT NULL,
  parent_id uuid,
  anchor jsonb NOT NULL CHECK(octet_length(anchor::text)<=4096),
  body text NOT NULL CHECK(length(body)<=4000),
  resolved boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  PRIMARY KEY(tenant_id,id),
  UNIQUE(tenant_id,workspace_id,id),
  FOREIGN KEY(tenant_id,workspace_id) REFERENCES workspaces(tenant_id,id),
  FOREIGN KEY(tenant_id,author_id) REFERENCES memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,workspace_id,parent_id) REFERENCES workspace_comments(tenant_id,workspace_id,id)
);
CREATE INDEX comment_workspace ON workspace_comments(tenant_id,workspace_id,id);
CREATE TABLE submission_participants (
  tenant_id uuid NOT NULL,
  submission_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY(tenant_id,submission_id,user_id),
  FOREIGN KEY(tenant_id,submission_id) REFERENCES submissions(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES memberships(tenant_id,user_id)
);
INSERT INTO submission_participants(tenant_id,submission_id,user_id) SELECT tenant_id,id,owner_id FROM submissions;
DO $policy$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['workspace_checkpoints','workspace_comments','submission_participants'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tab);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tab);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING(tenant_id=request_tenant()) WITH CHECK(tenant_id=request_tenant())',tab);
  END LOOP;
END $policy$;
GRANT SELECT,INSERT ON workspace_checkpoints,submission_participants TO netforge_app;
GRANT SELECT,INSERT,UPDATE ON workspace_comments TO netforge_app;
GRANT DELETE ON workspace_members TO netforge_app;
