ALTER TABLE audit_events ALTER COLUMN actor_id DROP NOT NULL;
ALTER TABLE audit_events ADD COLUMN actor_type text NOT NULL DEFAULT 'user' CHECK (actor_type IN ('user','service'));
ALTER TABLE audit_events ADD CONSTRAINT audit_actor_present CHECK (actor_type='service' OR actor_id IS NOT NULL);

CREATE TABLE grading_builds (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  registered_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE assignments (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  class_id uuid NOT NULL,
  lab_revision_id uuid NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  policy jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  archived boolean NOT NULL DEFAULT false,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,class_id) REFERENCES classes(tenant_id,id),
  FOREIGN KEY (tenant_id,lab_revision_id) REFERENCES lab_revisions(tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES memberships(tenant_id,user_id)
);
CREATE TABLE workspaces (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  lab_revision_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  engine_build text NOT NULL CHECK (engine_build ~ '^[0-9a-f]{64}$'),
  content_digest text NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  frozen boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,assignment_id,owner_id,lab_revision_id),
  FOREIGN KEY (tenant_id,assignment_id) REFERENCES assignments(tenant_id,id),
  FOREIGN KEY (tenant_id,lab_revision_id) REFERENCES lab_revisions(tenant_id,id),
  FOREIGN KEY (tenant_id,owner_id) REFERENCES memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,content_digest) REFERENCES artifacts(tenant_id,digest)
);
CREATE TABLE workspace_members (
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('editor','viewer')),
  PRIMARY KEY (tenant_id,workspace_id,user_id),
  FOREIGN KEY (tenant_id,workspace_id) REFERENCES workspaces(tenant_id,id),
  FOREIGN KEY (tenant_id,user_id) REFERENCES memberships(tenant_id,user_id)
);
CREATE TABLE hint_receipts (
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  hint_id text NOT NULL,
  requested_by uuid NOT NULL,
  penalty integer NOT NULL CHECK (penalty BETWEEN 0 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,workspace_id,hint_id),
  FOREIGN KEY (tenant_id,workspace_id) REFERENCES workspaces(tenant_id,id),
  FOREIGN KEY (tenant_id,requested_by) REFERENCES memberships(tenant_id,user_id)
);
CREATE TABLE submissions (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  lab_revision_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  submitted_by uuid NOT NULL,
  attempt integer NOT NULL CHECK (attempt>0),
  workspace_digest text NOT NULL,
  engine_build text NOT NULL CHECK (engine_build ~ '^[0-9a-f]{64}$'),
  policy jsonb NOT NULL,
  hint_penalty integer NOT NULL CHECK (hint_penalty>=0),
  started_at timestamptz NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,workspace_id,attempt),
  FOREIGN KEY (tenant_id,assignment_id) REFERENCES assignments(tenant_id,id),
  FOREIGN KEY (tenant_id,workspace_id) REFERENCES workspaces(tenant_id,id),
  FOREIGN KEY (tenant_id,lab_revision_id) REFERENCES lab_revisions(tenant_id,id),
  FOREIGN KEY (tenant_id,owner_id) REFERENCES memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,submitted_by) REFERENCES memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,workspace_digest) REFERENCES artifacts(tenant_id,digest)
);
CREATE TABLE grading_jobs (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  submission_id uuid NOT NULL,
  lab_revision_id uuid NOT NULL,
  input_digest text NOT NULL,
  engine_build text NOT NULL CHECK (engine_build ~ '^[0-9a-f]{64}$'),
  generation integer NOT NULL DEFAULT 0 CHECK (generation>=0),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','leased','complete','review')),
  attempts integer NOT NULL DEFAULT 0,
  lease_token uuid,
  lease_until timestamptz,
  static_result jsonb CHECK (octet_length(static_result::text)<=2097152),
  failure_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,submission_id),
  FOREIGN KEY (tenant_id,submission_id) REFERENCES submissions(tenant_id,id),
  FOREIGN KEY (tenant_id,lab_revision_id) REFERENCES lab_revisions(tenant_id,id),
  FOREIGN KEY (tenant_id,input_digest) REFERENCES artifacts(tenant_id,digest)
);
CREATE INDEX grading_queue ON grading_jobs(created_at) WHERE status IN ('queued','leased');
CREATE TABLE grade_results (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  submission_id uuid NOT NULL,
  job_id uuid NOT NULL,
  generation integer NOT NULL,
  lab_revision_id uuid NOT NULL,
  engine_build text NOT NULL,
  input_digest text NOT NULL,
  result jsonb NOT NULL CHECK (octet_length(result::text)<=2097152),
  needs_review boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,job_id,generation),
  FOREIGN KEY (tenant_id,submission_id) REFERENCES submissions(tenant_id,id),
  FOREIGN KEY (tenant_id,job_id) REFERENCES grading_jobs(tenant_id,id),
  FOREIGN KEY (tenant_id,lab_revision_id) REFERENCES lab_revisions(tenant_id,id),
  FOREIGN KEY (tenant_id,input_digest) REFERENCES artifacts(tenant_id,digest)
);
CREATE TABLE assessment_records (
  tenant_id uuid NOT NULL,
  submission_id uuid NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id,submission_id),
  FOREIGN KEY (tenant_id,submission_id) REFERENCES submissions(tenant_id,id)
);
CREATE TABLE grade_reviews (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  submission_id uuid NOT NULL,
  revision integer NOT NULL,
  grade_generation integer NOT NULL,
  editor_id uuid NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 8 AND 4000),
  manual_scores jsonb NOT NULL,
  override_percent numeric CHECK (override_percent BETWEEN 0 AND 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,submission_id,revision),
  FOREIGN KEY (tenant_id,submission_id) REFERENCES submissions(tenant_id,id),
  FOREIGN KEY (tenant_id,editor_id) REFERENCES memberships(tenant_id,user_id)
);
DO $policy$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['assignments','workspaces','workspace_members','hint_receipts','submissions','grading_jobs','grade_results','assessment_records','grade_reviews'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tab);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tab);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id=request_tenant()) WITH CHECK (tenant_id=request_tenant())',tab);
  END LOOP;
END
$policy$;
GRANT SELECT,INSERT,UPDATE ON assignments,workspaces,workspace_members,grading_jobs,assessment_records TO netforge_app;
GRANT SELECT,INSERT ON hint_receipts,submissions,grade_reviews TO netforge_app;
GRANT SELECT ON grade_results,grading_builds TO netforge_app;

CREATE FUNCTION register_grading_build(build text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF build !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Invalid build'; END IF;
  INSERT INTO grading_builds(digest) VALUES(build) ON CONFLICT(digest) DO UPDATE SET last_seen_at=now();
END $$;
CREATE FUNCTION claim_grading_job(token uuid) RETURNS TABLE(tenant_id uuid,id uuid,generation integer,input_digest text,engine_build text) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE chosen grading_jobs;
BEGIN
  WITH expired AS (
    UPDATE grading_jobs j SET status='review',failure_code='worker_lost',lease_token=NULL,lease_until=NULL,updated_at=now()
    WHERE j.status='leased' AND j.lease_until<now() AND j.attempts>=3 RETURNING j.tenant_id,j.submission_id,j.generation
  ), bumped AS (UPDATE assessment_records a SET revision=a.revision+1 FROM expired e WHERE a.tenant_id=e.tenant_id AND a.submission_id=e.submission_id RETURNING a.submission_id)
  INSERT INTO audit_events(tenant_id,actor_type,actor_id,action,target,details)
    SELECT e.tenant_id,'service',NULL,'grading.worker_lost',e.submission_id::text,jsonb_build_object('generation',e.generation) FROM expired e;
  SELECT j.* INTO chosen FROM grading_jobs j WHERE (j.status='queued' OR (j.status='leased' AND j.lease_until<now())) AND j.attempts<3 ORDER BY j.created_at,j.id FOR UPDATE SKIP LOCKED LIMIT 1;
  IF NOT FOUND THEN RETURN; END IF;
  RETURN QUERY UPDATE grading_jobs j SET status='leased',generation=j.generation+1,attempts=j.attempts+1,lease_token=token,lease_until=now()+interval '60 seconds',static_result=NULL,failure_code=NULL,updated_at=now()
    WHERE j.tenant_id=chosen.tenant_id AND j.id=chosen.id RETURNING j.tenant_id,j.id,j.generation,j.input_digest,j.engine_build;
END $$;
CREATE FUNCTION heartbeat_grading_job(school uuid,job uuid,gen integer,token uuid) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  WITH updated AS (UPDATE grading_jobs SET lease_until=now()+interval '60 seconds',updated_at=now() WHERE tenant_id=school AND id=job AND generation=gen AND lease_token=token AND status='leased' AND lease_until>now() RETURNING 1) SELECT EXISTS(SELECT 1 FROM updated)
$$;
CREATE FUNCTION save_static_grade(school uuid,job uuid,gen integer,token uuid,digest text,value jsonb) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  WITH updated AS (UPDATE grading_jobs SET static_result=value,updated_at=now() WHERE tenant_id=school AND id=job AND generation=gen AND lease_token=token AND input_digest=digest AND status='leased' AND lease_until>now() RETURNING 1) SELECT EXISTS(SELECT 1 FROM updated)
$$;
CREATE FUNCTION finish_grading_job(school uuid,job uuid,gen integer,token uuid,digest text,value jsonb,review boolean,failure text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE chosen grading_jobs;
BEGIN
  SELECT * INTO chosen FROM grading_jobs WHERE tenant_id=school AND id=job AND generation=gen AND lease_token=token AND input_digest=digest AND status='leased' AND lease_until>now() FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF value IS NOT NULL THEN
    INSERT INTO grade_results(tenant_id,id,submission_id,job_id,generation,lab_revision_id,engine_build,input_digest,result,needs_review)
      VALUES(school,gen_random_uuid(),chosen.submission_id,job,gen,chosen.lab_revision_id,chosen.engine_build,digest,value,review);
  END IF;
  UPDATE grading_jobs SET status=CASE WHEN review THEN 'review' ELSE 'complete' END,lease_token=NULL,lease_until=NULL,failure_code=left(failure,100),updated_at=now() WHERE tenant_id=school AND id=job;
  UPDATE assessment_records SET revision=revision+1 WHERE tenant_id=school AND submission_id=chosen.submission_id;
  INSERT INTO audit_events(tenant_id,actor_type,actor_id,action,target,details) VALUES(school,'service',NULL,'grading.completed',chosen.submission_id::text,jsonb_build_object('generation',gen,'review',review,'engineBuild',chosen.engine_build));
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION register_grading_build(text),claim_grading_job(uuid),heartbeat_grading_job(uuid,uuid,integer,uuid),save_static_grade(uuid,uuid,integer,uuid,text,jsonb),finish_grading_job(uuid,uuid,integer,uuid,text,jsonb,boolean,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION register_grading_build(text),claim_grading_job(uuid),heartbeat_grading_job(uuid,uuid,integer,uuid),save_static_grade(uuid,uuid,integer,uuid,text,jsonb),finish_grading_job(uuid,uuid,integer,uuid,text,jsonb,boolean,text) TO netforge_dispatcher;
