ALTER TABLE tenants ADD COLUMN settings_revision integer NOT NULL DEFAULT 1 CHECK(settings_revision>0);

CREATE TABLE learning_preferences (
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,user_id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES memberships(tenant_id,user_id)
);
CREATE TABLE learning_subjects (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,id),
  UNIQUE(tenant_id,user_id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES memberships(tenant_id,user_id)
);
CREATE TABLE learning_events (
  tenant_id uuid NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY,
  subject_id uuid NOT NULL,
  class_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  lab_revision_id uuid NOT NULL,
  source_key text NOT NULL CHECK(length(source_key) BETWEEN 1 AND 256),
  kind text NOT NULL CHECK(kind IN ('command','hint','active-time','workspace-opened')),
  label text NOT NULL CHECK(length(label)<=160),
  error_code text CHECK(error_code IN ('syntax','incomplete','ambiguous','permission','execution')),
  amount integer NOT NULL DEFAULT 1 CHECK(amount BETWEEN 0 AND 30),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,id),
  UNIQUE(tenant_id,subject_id,source_key),
  FOREIGN KEY(tenant_id,subject_id) REFERENCES learning_subjects(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY(tenant_id,class_id) REFERENCES classes(tenant_id,id),
  FOREIGN KEY(tenant_id,assignment_id) REFERENCES assignments(tenant_id,id),
  FOREIGN KEY(tenant_id,workspace_id) REFERENCES workspaces(tenant_id,id),
  FOREIGN KEY(tenant_id,lab_revision_id) REFERENCES lab_revisions(tenant_id,id)
);
CREATE INDEX learning_events_class_time ON learning_events(tenant_id,class_id,occurred_at,id);
CREATE INDEX learning_events_subject_time ON learning_events(tenant_id,subject_id,occurred_at,id);
CREATE INDEX learning_events_revision_time ON learning_events(tenant_id,lab_revision_id,occurred_at);

-- A collection receipt, not a second copy of the grade. Reports resolve current reviewed results and disclosure policy.
CREATE TABLE learning_attempts (
  tenant_id uuid NOT NULL,
  subject_id uuid NOT NULL,
  submission_id uuid NOT NULL,
  class_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  lab_revision_id uuid NOT NULL,
  shared boolean NOT NULL,
  collected_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,subject_id,submission_id),
  FOREIGN KEY(tenant_id,subject_id) REFERENCES learning_subjects(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY(tenant_id,submission_id) REFERENCES submissions(tenant_id,id),
  FOREIGN KEY(tenant_id,class_id) REFERENCES classes(tenant_id,id),
  FOREIGN KEY(tenant_id,assignment_id) REFERENCES assignments(tenant_id,id),
  FOREIGN KEY(tenant_id,lab_revision_id) REFERENCES lab_revisions(tenant_id,id)
);
CREATE INDEX learning_attempts_class ON learning_attempts(tenant_id,class_id,collected_at);
CREATE INDEX learning_attempts_revision ON learning_attempts(tenant_id,lab_revision_id,collected_at);
CREATE TABLE learning_clocks (
  tenant_id uuid NOT NULL,
  subject_id uuid NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,subject_id),
  FOREIGN KEY(tenant_id,subject_id) REFERENCES learning_subjects(tenant_id,id) ON DELETE CASCADE
);
DO $policy$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['learning_preferences','learning_subjects','learning_events','learning_attempts','learning_clocks'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tab);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tab);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id=request_tenant()) WITH CHECK (tenant_id=request_tenant())',tab);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON %I TO netforge_app',tab);
  END LOOP;
END
$policy$;
GRANT USAGE ON SEQUENCE learning_events_id_seq TO netforge_app;

-- Only the restricted infrastructure worker can remove expired analytics across schools.
CREATE FUNCTION purge_learning_analytics(p_limit integer DEFAULT 1000) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE events_removed integer; attempts_removed integer; clocks_removed integer;
BEGIN
  IF p_limit<1 OR p_limit>10000 THEN RAISE EXCEPTION 'Invalid retention batch size'; END IF;
  WITH expired AS (
    SELECT e.tenant_id,e.id FROM learning_events e JOIN tenants t ON t.id=e.tenant_id
    WHERE e.occurred_at<now()-((CASE WHEN (t.settings->>'retentionDays') ~ '^[0-9]{1,4}$' THEN greatest(1,least(3650,(t.settings->>'retentionDays')::integer)) ELSE 365 END)*interval '1 day')
    ORDER BY e.occurred_at,e.id LIMIT p_limit FOR UPDATE OF e SKIP LOCKED
  ), removed AS (DELETE FROM learning_events e USING expired x WHERE e.tenant_id=x.tenant_id AND e.id=x.id RETURNING 1)
  SELECT count(*) INTO events_removed FROM removed;
  WITH expired AS (
    SELECT l.tenant_id,l.subject_id,l.submission_id FROM learning_attempts l JOIN tenants t ON t.id=l.tenant_id
    WHERE l.collected_at<now()-((CASE WHEN (t.settings->>'retentionDays') ~ '^[0-9]{1,4}$' THEN greatest(1,least(3650,(t.settings->>'retentionDays')::integer)) ELSE 365 END)*interval '1 day')
    ORDER BY l.collected_at,l.submission_id LIMIT p_limit FOR UPDATE OF l SKIP LOCKED
  ), removed AS (DELETE FROM learning_attempts l USING expired x WHERE l.tenant_id=x.tenant_id AND l.subject_id=x.subject_id AND l.submission_id=x.submission_id RETURNING 1)
  SELECT count(*) INTO attempts_removed FROM removed;
  WITH expired AS (SELECT tenant_id,subject_id FROM learning_clocks WHERE received_at<now()-interval '1 day' ORDER BY received_at LIMIT p_limit FOR UPDATE SKIP LOCKED),
  removed AS (DELETE FROM learning_clocks l USING expired x WHERE l.tenant_id=x.tenant_id AND l.subject_id=x.subject_id RETURNING 1)
  SELECT count(*) INTO clocks_removed FROM removed;
  RETURN jsonb_build_object('events',events_removed,'attempts',attempts_removed,'clocks',clocks_removed);
END $$;
REVOKE ALL ON FUNCTION purge_learning_analytics(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_learning_analytics(integer) TO netforge_dispatcher;
