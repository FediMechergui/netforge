ALTER TABLE users ADD COLUMN deleted_at timestamptz;
-- Invalidate settings forms opened before retention holds became available.
UPDATE tenants SET settings_revision=settings_revision+1;

CREATE TABLE retention_status (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id),
  checked_at timestamptz NOT NULL DEFAULT now(),
  workspaces_removed bigint NOT NULL DEFAULT 0,
  audit_events_removed bigint NOT NULL DEFAULT 0
);
ALTER TABLE retention_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE retention_status FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON retention_status USING(tenant_id=request_tenant());
GRANT SELECT ON retention_status TO netforge_app;

-- A committed tombstone precedes filesystem deletion, so a crash can never roll back a deleted file's metadata.
CREATE TABLE artifact_gc_queue (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  digest text NOT NULL CHECK(digest ~ '^[0-9a-f]{64}$'),
  queued_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,digest)
);
REVOKE ALL ON artifact_gc_queue FROM PUBLIC;
CREATE INDEX workspace_retention ON workspaces(updated_at,tenant_id,id);
CREATE INDEX submission_workspace_retention ON submissions(tenant_id,workspace_id,submitted_at);
CREATE INDEX practice_workspace_retention ON practice_checks(tenant_id,workspace_id,created_at);
CREATE INDEX artifact_retention ON artifacts(created_at,tenant_id,digest);

CREATE FUNCTION retention_days(settings jsonb,field text) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public AS $$
  SELECT CASE WHEN settings->>field ~ '^[0-9]{1,4}$'
    THEN greatest(1,least(3650,(settings->>field)::integer)) ELSE 365 END
$$;
REVOKE ALL ON FUNCTION retention_days(jsonb,text) FROM PUBLIC;

-- Evaluate eligibility before the batch limit and again after locking. Blocked old work must not starve later rows.
CREATE FUNCTION workspace_retention_ready(p_tenant uuid,p_workspace uuid,p_policy jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT EXISTS(SELECT 1 FROM public.workspaces w
    JOIN public.assignments a ON a.tenant_id=w.tenant_id AND a.id=w.assignment_id
    JOIN public.classes c ON c.tenant_id=a.tenant_id AND c.id=a.class_id
    CROSS JOIN LATERAL (SELECT now()-public.retention_days(p_policy,'assessmentRetentionDays')*interval '1 day' AS cutoff) age
    WHERE w.tenant_id=p_tenant AND w.id=p_workspace AND (a.archived OR c.archived)
      AND coalesce(p_policy->>'assessmentRetentionHold','false')<>'true'
      AND greatest(w.updated_at,a.updated_at,c.updated_at)<age.cutoff
      AND NOT EXISTS(SELECT 1 FROM public.collaboration_rooms r WHERE r.tenant_id=w.tenant_id AND r.workspace_id=w.id AND r.lease_until>now())
      AND NOT EXISTS(SELECT 1 FROM public.submissions s WHERE s.tenant_id=w.tenant_id AND s.workspace_id=w.id AND s.submitted_at>=age.cutoff)
      AND NOT EXISTS(SELECT 1 FROM public.practice_checks p WHERE p.tenant_id=w.tenant_id AND p.workspace_id=w.id AND p.created_at>=age.cutoff)
      AND NOT EXISTS(SELECT 1 FROM public.workspace_checkpoints p WHERE p.tenant_id=w.tenant_id AND p.workspace_id=w.id AND p.created_at>=age.cutoff)
      AND NOT EXISTS(SELECT 1 FROM public.workspace_comments m WHERE m.tenant_id=w.tenant_id AND m.workspace_id=w.id AND m.updated_at>=age.cutoff)
      AND NOT EXISTS(SELECT 1 FROM public.grade_reviews r JOIN public.submissions s ON s.tenant_id=r.tenant_id AND s.id=r.submission_id
        WHERE s.tenant_id=w.tenant_id AND s.workspace_id=w.id AND r.created_at>=age.cutoff)
      AND NOT EXISTS(SELECT 1 FROM public.grading_jobs j WHERE j.tenant_id=w.tenant_id
        AND (j.submission_id IN(SELECT s.id FROM public.submissions s WHERE s.tenant_id=w.tenant_id AND s.workspace_id=w.id)
          OR j.practice_check_id IN(SELECT p.id FROM public.practice_checks p WHERE p.tenant_id=w.tenant_id AND p.workspace_id=w.id))
        AND (j.status IN('queued','leased') OR j.updated_at>=age.cutoff)))
$$;
REVOKE ALL ON FUNCTION workspace_retention_ready(uuid,uuid,jsonb) FROM PUBLIC;

CREATE FUNCTION purge_school_records(p_limit integer DEFAULT 25) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE candidate record; policy jsonb; n integer; removed integer:=0; audits integer:=0;
BEGIN
  IF p_limit<1 OR p_limit>100 THEN RAISE EXCEPTION 'Invalid retention batch'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('netforge-backup-retention'));
  -- Active courses are retained. The clock begins after archiving and the latest workspace/assessment change.
  FOR candidate IN SELECT w.tenant_id,w.id FROM public.workspaces w
    JOIN public.assignments a ON a.tenant_id=w.tenant_id AND a.id=w.assignment_id
    JOIN public.classes c ON c.tenant_id=a.tenant_id AND c.id=a.class_id
    JOIN public.tenants t ON t.id=w.tenant_id
    WHERE (a.archived OR c.archived) AND coalesce(t.settings->>'assessmentRetentionHold','false')<>'true'
      AND greatest(w.updated_at,a.updated_at,c.updated_at)<now()-public.retention_days(t.settings,'assessmentRetentionDays')*interval '1 day'
      AND public.workspace_retention_ready(w.tenant_id,w.id,t.settings)
    ORDER BY w.updated_at,w.tenant_id,w.id LIMIT p_limit FOR UPDATE OF w SKIP LOCKED
  LOOP
    BEGIN
    SELECT settings INTO policy FROM public.tenants WHERE id=candidate.tenant_id FOR SHARE NOWAIT;
    PERFORM 1 FROM public.assignments a JOIN public.workspaces w ON w.tenant_id=a.tenant_id AND w.assignment_id=a.id
      JOIN public.classes c ON c.tenant_id=a.tenant_id AND c.id=a.class_id
      WHERE w.tenant_id=candidate.tenant_id AND w.id=candidate.id FOR SHARE OF a,c NOWAIT;
    -- Do not wait behind a writer that may need the workspace lock. Retry that record on a later maintenance run.
    PERFORM 1 FROM public.submissions WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id FOR UPDATE NOWAIT;
    PERFORM 1 FROM public.practice_checks WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id FOR UPDATE NOWAIT;
    PERFORM 1 FROM public.grading_jobs j WHERE j.tenant_id=candidate.tenant_id AND
      (j.submission_id IN(SELECT id FROM public.submissions WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id)
       OR j.practice_check_id IN(SELECT id FROM public.practice_checks WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id)) FOR UPDATE NOWAIT;
    PERFORM 1 FROM public.collaboration_rooms WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id FOR UPDATE NOWAIT;
    PERFORM 1 FROM public.classroom_action_targets WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id FOR UPDATE NOWAIT;
    PERFORM 1 FROM public.workspace_comments WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id FOR UPDATE NOWAIT;
    IF NOT public.workspace_retention_ready(candidate.tenant_id,candidate.id,policy) THEN CONTINUE; END IF;

    DELETE FROM public.learning_attempts WHERE tenant_id=candidate.tenant_id AND submission_id IN
      (SELECT id FROM public.submissions WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id);
    DELETE FROM public.learning_events WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id;
    DELETE FROM public.classroom_action_receipts WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id;
    DELETE FROM public.classroom_action_targets WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id;
    DELETE FROM public.class_spotlights WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id;
    DELETE FROM public.grade_results WHERE tenant_id=candidate.tenant_id AND job_id IN
      (SELECT id FROM public.grading_jobs j WHERE j.tenant_id=candidate.tenant_id AND
        (j.submission_id IN(SELECT id FROM public.submissions WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id)
         OR j.practice_check_id IN(SELECT id FROM public.practice_checks WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id)));
    DELETE FROM public.grade_reviews WHERE tenant_id=candidate.tenant_id AND submission_id IN
      (SELECT id FROM public.submissions WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id);
    DELETE FROM public.assessment_records WHERE tenant_id=candidate.tenant_id AND submission_id IN
      (SELECT id FROM public.submissions WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id);
    DELETE FROM public.grading_jobs j WHERE j.tenant_id=candidate.tenant_id AND
      (j.submission_id IN(SELECT id FROM public.submissions WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id)
       OR j.practice_check_id IN(SELECT id FROM public.practice_checks WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id));
    DELETE FROM public.submission_participants WHERE tenant_id=candidate.tenant_id AND submission_id IN
      (SELECT id FROM public.submissions WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id);
    DELETE FROM public.submissions WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id;
    DELETE FROM public.practice_checks WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id;
    DELETE FROM public.workspace_checkpoints WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id;
    DELETE FROM public.workspace_comments WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id;
    DELETE FROM public.collaboration_commands WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id;
    DELETE FROM public.collaboration_rooms WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id;
    DELETE FROM public.workspace_device_assignments WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id;
    DELETE FROM public.hint_receipts WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id;
    DELETE FROM public.workspace_members WHERE tenant_id=candidate.tenant_id AND workspace_id=candidate.id;
    DELETE FROM public.workspaces WHERE tenant_id=candidate.tenant_id AND id=candidate.id;
    removed:=removed+1;
    INSERT INTO public.retention_status(tenant_id,workspaces_removed) VALUES(candidate.tenant_id,1)
      ON CONFLICT(tenant_id) DO UPDATE SET checked_at=now(),workspaces_removed=retention_status.workspaces_removed+1;
    EXCEPTION WHEN lock_not_available THEN CONTINUE;
    END;
  END LOOP;

  FOR candidate IN SELECT t.id,t.settings FROM public.tenants t LEFT JOIN public.retention_status s ON s.tenant_id=t.id
    ORDER BY s.checked_at NULLS FIRST,t.id LIMIT p_limit FOR SHARE OF t SKIP LOCKED LOOP
    WITH expired AS(SELECT id FROM public.audit_events WHERE tenant_id=candidate.id
      AND created_at<now()-public.retention_days(candidate.settings,'auditRetentionDays')*interval '1 day'
      ORDER BY created_at,id LIMIT p_limit*20 FOR UPDATE SKIP LOCKED)
      DELETE FROM public.audit_events e USING expired x WHERE e.tenant_id=candidate.id AND e.id=x.id;
    GET DIAGNOSTICS n=ROW_COUNT;audits:=audits+n;
    INSERT INTO public.retention_status(tenant_id,audit_events_removed) VALUES(candidate.id,n)
      ON CONFLICT(tenant_id) DO UPDATE SET checked_at=now(),audit_events_removed=retention_status.audit_events_removed+n;
    DELETE FROM public.lti_grade_deliveries WHERE tenant_id=candidate.id AND id IN
      (SELECT id FROM public.lti_grade_deliveries WHERE tenant_id=candidate.id AND status IN('delivered','failed','superseded')
        AND created_at<now()-public.retention_days(candidate.settings,'auditRetentionDays')*interval '1 day' ORDER BY created_at,id LIMIT p_limit*20);
  END LOOP;
  -- Short-lived credentials and previews are operational state, not retained assessment evidence.
  DELETE FROM public.sessions WHERE token_hash IN(SELECT token_hash FROM public.sessions WHERE expires_at<now()-interval '1 day' OR revoked_at<now()-interval '1 day' LIMIT p_limit*20);
  DELETE FROM public.oidc_states WHERE state_hash IN(SELECT state_hash FROM public.oidc_states WHERE expires_at<now()-interval '1 day' LIMIT p_limit*20);
  DELETE FROM public.lti_states WHERE state_hash IN(SELECT state_hash FROM public.lti_states WHERE expires_at<now()-interval '1 day' LIMIT p_limit*20);
  DELETE FROM public.lti_launches WHERE (tenant_id,id) IN(SELECT tenant_id,id FROM public.lti_launches WHERE expires_at<now() LIMIT p_limit*20);
  DELETE FROM public.scorm_launches WHERE (tenant_id,id) IN(SELECT tenant_id,id FROM public.scorm_launches WHERE expires_at<now() LIMIT p_limit*20);
  DELETE FROM public.roster_import_previews WHERE (tenant_id,id) IN(SELECT tenant_id,id FROM public.roster_import_previews WHERE expires_at<now() LIMIT p_limit*20);
  DELETE FROM public.lti_roster_previews WHERE (tenant_id,id) IN(SELECT tenant_id,id FROM public.lti_roster_previews WHERE expires_at<now() LIMIT p_limit*20);
  DELETE FROM public.idempotency_keys WHERE (tenant_id,user_id,route,key) IN(SELECT tenant_id,user_id,route,key FROM public.idempotency_keys WHERE created_at<now()-interval '30 days' LIMIT p_limit*20);
  RETURN jsonb_build_object('workspaces',removed,'auditEvents',audits);
END $$;
REVOKE ALL ON FUNCTION purge_school_records(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_school_records(integer) TO netforge_dispatcher;

CREATE FUNCTION retire_unused_artifacts(p_limit integer DEFAULT 100) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE ref record; condition text:=''; removed integer;
BEGIN
  IF p_limit<1 OR p_limit>1000 THEN RAISE EXCEPTION 'Invalid artifact batch'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('netforge-backup-retention'));
  DELETE FROM public.artifact_gc_queue WHERE (tenant_id,digest) IN
    (SELECT q.tenant_id,q.digest FROM public.artifact_gc_queue q JOIN public.artifacts a ON a.tenant_id=q.tenant_id AND a.digest=q.digest LIMIT p_limit);
  -- Derive every reference from the actual FK inventory. A later feature cannot accidentally lose its artifacts.
  FOR ref IN SELECT ns.nspname AS schema_name,rel.relname AS table_name,
      string_agg(format('r.%I=a.%I',child.attname,parent.attname),' AND ' ORDER BY k.n) AS predicate
    FROM pg_constraint c JOIN pg_class rel ON rel.oid=c.conrelid JOIN pg_namespace ns ON ns.oid=rel.relnamespace
    CROSS JOIN LATERAL unnest(c.conkey,c.confkey) WITH ORDINALITY AS k(child_key,parent_key,n)
    JOIN pg_attribute child ON child.attrelid=c.conrelid AND child.attnum=k.child_key
    JOIN pg_attribute parent ON parent.attrelid=c.confrelid AND parent.attnum=k.parent_key
    WHERE c.contype='f' AND c.confrelid='public.artifacts'::regclass
    GROUP BY c.oid,ns.nspname,rel.relname
  LOOP condition:=condition||format(' AND NOT EXISTS(SELECT 1 FROM %I.%I r WHERE %s)',ref.schema_name,ref.table_name,ref.predicate); END LOOP;
  EXECUTE 'WITH candidates AS(SELECT a.tenant_id,a.digest FROM public.artifacts a WHERE a.created_at<now()-interval ''1 day'''||condition||
    ' ORDER BY a.created_at,a.tenant_id,a.digest LIMIT $1 FOR UPDATE OF a SKIP LOCKED), removed AS(DELETE FROM public.artifacts a USING candidates c WHERE a.tenant_id=c.tenant_id AND a.digest=c.digest RETURNING a.tenant_id,a.digest)
     INSERT INTO public.artifact_gc_queue(tenant_id,digest) SELECT tenant_id,digest FROM removed ON CONFLICT DO NOTHING' USING p_limit;
  GET DIAGNOSTICS removed=ROW_COUNT;RETURN removed;
END $$;
CREATE FUNCTION artifact_gc_candidates(p_limit integer DEFAULT 100) RETURNS TABLE(tenant_id uuid,digest text)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT q.tenant_id,q.digest FROM public.artifact_gc_queue q WHERE NOT EXISTS
    (SELECT 1 FROM public.artifacts a WHERE a.tenant_id=q.tenant_id AND a.digest=q.digest)
    ORDER BY q.queued_at,q.tenant_id,q.digest LIMIT greatest(1,least(p_limit,1000))
$$;
CREATE FUNCTION artifact_present(p_tenant uuid,p_digest text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT EXISTS(SELECT 1 FROM public.artifacts WHERE tenant_id=p_tenant AND digest=p_digest)
$$;
CREATE FUNCTION finish_artifact_gc(p_tenant uuid,p_digest text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  DELETE FROM public.artifact_gc_queue WHERE tenant_id=p_tenant AND digest=p_digest
$$;
REVOKE ALL ON FUNCTION retire_unused_artifacts(integer),artifact_gc_candidates(integer),artifact_present(uuid,text),finish_artifact_gc(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION retire_unused_artifacts(integer),artifact_gc_candidates(integer),artifact_present(uuid,text),finish_artifact_gc(uuid,text) TO netforge_dispatcher;

CREATE FUNCTION erase_own_account(p_session text,p_revision integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE person public.users%ROWTYPE; school record; verified_mfa boolean; schools integer:=0;
BEGIN
  SELECT * INTO person FROM public.users WHERE id=public.request_user() FOR UPDATE;
  IF person.id IS NULL OR person.state<>'active' THEN RETURN jsonb_build_object('error','account_unavailable'); END IF;
  IF person.auth_version<>p_revision THEN RETURN jsonb_build_object('error','revision_conflict'); END IF;
  SELECT mfa INTO verified_mfa FROM public.sessions WHERE token_hash=p_session AND user_id=person.id
    AND revoked_at IS NULL AND expires_at>now() AND auth_version=person.auth_version;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','session_expired'); END IF;
  -- The same school lock serializes role changes and simultaneous administrator deletions.
  PERFORM 1 FROM public.tenants t JOIN public.memberships m ON m.tenant_id=t.id
    WHERE m.user_id=person.id ORDER BY t.id FOR UPDATE OF t;
  FOR school IN SELECT m.tenant_id,m.role,m.state,t.settings FROM public.memberships m JOIN public.tenants t ON t.id=m.tenant_id WHERE m.user_id=person.id LOOP
    IF school.state='active' AND school.role<>'student' AND school.settings->>'requireMfa'='true' AND NOT verified_mfa
      THEN RETURN jsonb_build_object('error','mfa_required'); END IF;
    IF school.state='active' AND school.role='administrator' AND NOT EXISTS
      (SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id WHERE m.tenant_id=school.tenant_id
        AND m.user_id<>person.id AND m.role='administrator' AND m.state='active' AND u.state='active')
      THEN RETURN jsonb_build_object('error','last_administrator'); END IF;
  END LOOP;
  FOR school IN SELECT tenant_id FROM public.memberships WHERE user_id=person.id LOOP
    schools:=schools+1;
    DELETE FROM public.learning_subjects WHERE tenant_id=school.tenant_id AND user_id=person.id;
    DELETE FROM public.learning_preferences WHERE tenant_id=school.tenant_id AND user_id=person.id;
    DELETE FROM public.idempotency_keys WHERE tenant_id=school.tenant_id AND user_id=person.id;
    DELETE FROM public.lti_launches WHERE tenant_id=school.tenant_id AND user_id=person.id;
    DELETE FROM public.scorm_launches WHERE tenant_id=school.tenant_id AND user_id=person.id;
    DELETE FROM public.lti_grade_deliveries WHERE tenant_id=school.tenant_id AND (user_id=person.id OR created_by=person.id);
    DELETE FROM public.lti_identities WHERE tenant_id=school.tenant_id AND user_id=person.id;
    DELETE FROM public.roster_import_previews WHERE tenant_id=school.tenant_id AND (created_by=person.id OR position(person.id::text IN members::text)>0);
    DELETE FROM public.lti_roster_previews WHERE tenant_id=school.tenant_id AND (created_by=person.id OR position(person.id::text IN members::text)>0);
    UPDATE public.workspace_comments SET body='',deleted_at=now(),updated_at=now(),revision=revision+1 WHERE tenant_id=school.tenant_id AND author_id=person.id AND deleted_at IS NULL;
    DELETE FROM public.workspace_device_assignments WHERE tenant_id=school.tenant_id AND user_id=person.id;
    DELETE FROM public.workspace_members WHERE tenant_id=school.tenant_id AND user_id=person.id;
    UPDATE public.invitations SET revoked_at=coalesce(revoked_at,now()) WHERE tenant_id=school.tenant_id AND created_by=person.id;
    UPDATE public.enrollments SET state='removed',external_id=NULL,revision=revision+1 WHERE tenant_id=school.tenant_id AND user_id=person.id;
    UPDATE public.memberships SET state='removed',revision=revision+1 WHERE tenant_id=school.tenant_id AND user_id=person.id;
    INSERT INTO public.audit_events(tenant_id,actor_id,action,target,details) VALUES(school.tenant_id,person.id,'account.deleted',person.id::text,'{"assessmentRecordsRetained":true}'::jsonb);
  END LOOP;
  DELETE FROM public.sessions WHERE user_id=person.id;
  UPDATE public.users SET display_name='Deleted account',email=NULL,issuer='netforge:deleted',subject=id::text,
    state='deleted',auth_version=auth_version+1,deleted_at=now() WHERE id=person.id;
  RETURN jsonb_build_object('deleted',true,'schools',schools,'assessmentRecordsRetained',true);
END $$;
REVOKE ALL ON FUNCTION erase_own_account(text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION erase_own_account(text,integer) TO netforge_app;
