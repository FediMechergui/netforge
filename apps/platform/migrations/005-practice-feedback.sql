CREATE TABLE practice_checks (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  workspace_revision integer NOT NULL CHECK (workspace_revision>0),
  requested_by uuid NOT NULL,
  lab_revision_id uuid NOT NULL,
  engine_build text NOT NULL CHECK (engine_build ~ '^[0-9a-f]{64}$'),
  input_digest text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,workspace_id,workspace_revision),
  FOREIGN KEY (tenant_id,workspace_id) REFERENCES workspaces(tenant_id,id),
  FOREIGN KEY (tenant_id,requested_by) REFERENCES memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,lab_revision_id) REFERENCES lab_revisions(tenant_id,id),
  FOREIGN KEY (tenant_id,input_digest) REFERENCES artifacts(tenant_id,digest)
);
ALTER TABLE practice_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE practice_checks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON practice_checks USING(tenant_id=request_tenant()) WITH CHECK(tenant_id=request_tenant());
GRANT SELECT,INSERT ON practice_checks TO netforge_app;
CREATE INDEX practice_workspace_time ON practice_checks(tenant_id,workspace_id,created_at DESC);

ALTER TABLE grading_jobs ALTER COLUMN submission_id DROP NOT NULL;
ALTER TABLE grading_jobs ADD COLUMN practice_check_id uuid;
ALTER TABLE grading_jobs ADD CONSTRAINT grading_practice_reference FOREIGN KEY(tenant_id,practice_check_id) REFERENCES practice_checks(tenant_id,id);
ALTER TABLE grading_jobs ADD CONSTRAINT grading_one_target CHECK(num_nonnulls(submission_id,practice_check_id)=1);
ALTER TABLE grading_jobs ADD CONSTRAINT grading_practice_unique UNIQUE(tenant_id,practice_check_id);
ALTER TABLE grade_results ALTER COLUMN submission_id DROP NOT NULL;
ALTER TABLE grade_results ADD COLUMN practice_check_id uuid;
ALTER TABLE grade_results ADD CONSTRAINT result_practice_reference FOREIGN KEY(tenant_id,practice_check_id) REFERENCES practice_checks(tenant_id,id);
ALTER TABLE grade_results ADD CONSTRAINT result_one_target CHECK(num_nonnulls(submission_id,practice_check_id)=1);

CREATE OR REPLACE FUNCTION claim_grading_job(token uuid) RETURNS TABLE(tenant_id uuid,id uuid,generation integer,input_digest text,engine_build text) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE chosen grading_jobs;
BEGIN
  WITH expired AS (
    UPDATE grading_jobs j SET status='review',failure_code='worker_lost',lease_token=NULL,lease_until=NULL,updated_at=now()
    WHERE j.status='leased' AND j.lease_until<now() AND j.attempts>=3 RETURNING j.tenant_id,j.submission_id,j.practice_check_id,j.generation
  ), bumped AS (UPDATE assessment_records a SET revision=a.revision+1 FROM expired e WHERE a.tenant_id=e.tenant_id AND a.submission_id=e.submission_id RETURNING a.submission_id)
  INSERT INTO audit_events(tenant_id,actor_type,actor_id,action,target,details)
    SELECT e.tenant_id,'service',NULL,CASE WHEN e.submission_id IS NULL THEN 'practice.worker_lost' ELSE 'grading.worker_lost' END,coalesce(e.submission_id,e.practice_check_id)::text,jsonb_build_object('generation',e.generation) FROM expired e;
  SELECT j.* INTO chosen FROM grading_jobs j WHERE (j.status='queued' OR (j.status='leased' AND j.lease_until<now())) AND j.attempts<3
    ORDER BY (j.submission_id IS NULL),j.created_at,j.id FOR UPDATE SKIP LOCKED LIMIT 1;
  IF NOT FOUND THEN RETURN; END IF;
  RETURN QUERY UPDATE grading_jobs j SET status='leased',generation=j.generation+1,attempts=j.attempts+1,lease_token=token,lease_until=now()+interval '60 seconds',static_result=NULL,failure_code=NULL,updated_at=now()
    WHERE j.tenant_id=chosen.tenant_id AND j.id=chosen.id RETURNING j.tenant_id,j.id,j.generation,j.input_digest,j.engine_build;
END $$;
CREATE OR REPLACE FUNCTION finish_grading_job(school uuid,job uuid,gen integer,token uuid,digest text,value jsonb,review boolean,failure text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE chosen grading_jobs;
BEGIN
  SELECT * INTO chosen FROM grading_jobs WHERE tenant_id=school AND id=job AND generation=gen AND lease_token=token AND input_digest=digest AND status='leased' AND lease_until>now() FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF value IS NOT NULL THEN
    INSERT INTO grade_results(tenant_id,id,submission_id,practice_check_id,job_id,generation,lab_revision_id,engine_build,input_digest,result,needs_review)
      VALUES(school,gen_random_uuid(),chosen.submission_id,chosen.practice_check_id,job,gen,chosen.lab_revision_id,chosen.engine_build,digest,value,review);
  END IF;
  UPDATE grading_jobs SET status=CASE WHEN review THEN 'review' ELSE 'complete' END,lease_token=NULL,lease_until=NULL,failure_code=left(failure,100),updated_at=now() WHERE tenant_id=school AND id=job;
  UPDATE assessment_records SET revision=revision+1 WHERE tenant_id=school AND submission_id=chosen.submission_id;
  INSERT INTO audit_events(tenant_id,actor_type,actor_id,action,target,details)
    VALUES(school,'service',NULL,CASE WHEN chosen.submission_id IS NULL THEN 'practice.completed' ELSE 'grading.completed' END,coalesce(chosen.submission_id,chosen.practice_check_id)::text,jsonb_build_object('generation',gen,'review',review,'engineBuild',chosen.engine_build));
  RETURN true;
END $$;
