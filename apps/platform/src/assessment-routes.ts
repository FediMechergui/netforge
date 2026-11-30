import { z } from 'zod';
import type { Context,Route } from './server.ts';
import type { Transaction,TenantIdentity } from './db.ts';
import type { PlatformConfig } from './config.ts';
import { paginationSchema,parse,uuidSchema } from './http.ts';
import { assignmentSchema,workspaceSaveSchema,submissionSchema,gradeReviewSchema,regradeSchema } from './assessment-schema.ts';
import { assignmentAccess,assignmentPackage,createAssignment,listAssignments,revisionContent,updateAssignment } from './assignments.ts';
import { createWorkspace,getWorkspace,listWorkspaces,requestHint,saveWorkspace } from './workspaces.ts';
import { getSubmission,listSubmissions,regradeSubmission,reviewSubmission,submissionAccess,submitWorkspace } from './submissions.ts';
import { readArtifact } from './artifacts.ts';
import { assignmentGradebook } from './gradebook.ts';
import { latestPractice,practiceResult,practiceSchema,requestPractice } from './practice.ts';

interface Router {add:(route:Route)=>void;school:<T>(ctx:Context,action:(tx:Transaction,actor:TenantIdentity)=>Promise<T>)=>Promise<T>;config:PlatformConfig}
export function registerAssessmentRoutes({add,school,config}:Router){
  const id=(ctx:Context)=>parse(uuidSchema,ctx.params.id);
  const page=(ctx:Context)=>parse(paginationSchema,Object.fromEntries(ctx.url.searchParams));
  add({method:'GET',path:'/api/v1/schools/:tenant/classes/:id/assignments',operation:'classAssignments',handler:ctx=>school(ctx,(tx,a)=>{const p=page(ctx);return listAssignments(tx,a,id(ctx),p.limit,p.after);})});
  add({method:'POST',path:'/api/v1/schools/:tenant/classes/:id/assignments',operation:'createAssignment',body:assignmentSchema,status:201,handler:ctx=>school(ctx,(tx,a)=>createAssignment(tx,a,ctx.request,config,id(ctx),ctx.body))});
  add({method:'GET',path:'/api/v1/schools/:tenant/assignments/:id',operation:'getAssignment',handler:ctx=>school(ctx,(tx,a)=>assignmentAccess(tx,a,id(ctx)))});
  add({method:'GET',path:'/api/v1/schools/:tenant/assignments/:id/gradebook',operation:'assignmentGradebook',handler:ctx=>school(ctx,(tx,a)=>{const p=parse(paginationSchema.extend({limit:z.coerce.number().int().min(1).max(10).default(10)}),Object.fromEntries(ctx.url.searchParams));return assignmentGradebook(tx,a,config,id(ctx),p.limit,p.after);})});
  add({method:'PUT',path:'/api/v1/schools/:tenant/assignments/:id',operation:'saveAssignment',body:assignmentSchema,handler:ctx=>school(ctx,(tx,a)=>updateAssignment(tx,a,ctx.request,config,id(ctx),ctx.body))});
  add({method:'GET',path:'/api/v1/schools/:tenant/assignments/:id/content',operation:'assignmentContent',handler:ctx=>school(ctx,(tx,a)=>assignmentPackage(tx,a,config,id(ctx)))});
  add({method:'GET',path:'/api/v1/schools/:tenant/assignments/:id/reference',operation:'instructorReference',handler:ctx=>school(ctx,async(tx,a)=>{const assignment=await assignmentAccess(tx,a,id(ctx),true);return revisionContent(tx,a,config,assignment.lab_revision_id);})});
  add({method:'POST',path:'/api/v1/schools/:tenant/assignments/:id/workspaces',operation:'startWorkspace',body:z.object({}).strict(),status:201,handler:ctx=>school(ctx,(tx,a)=>createWorkspace(tx,a,ctx.request,config,id(ctx)))});
  add({method:'GET',path:'/api/v1/schools/:tenant/assignments/:id/workspaces',operation:'assignmentWorkspaces',handler:ctx=>school(ctx,(tx,a)=>{const p=page(ctx);return listWorkspaces(tx,a,id(ctx),p.limit,p.after);})});
  add({method:'GET',path:'/api/v1/schools/:tenant/workspaces/:id',operation:'getWorkspace',handler:ctx=>school(ctx,(tx,a)=>getWorkspace(tx,a,config,id(ctx)))});
  add({method:'GET',path:'/api/v1/schools/:tenant/workspaces/:id/feedback',operation:'latestPracticeFeedback',handler:ctx=>school(ctx,(tx,a)=>latestPractice(tx,a,config,id(ctx)))});
  add({method:'POST',path:'/api/v1/schools/:tenant/workspaces/:id/feedback',operation:'requestPracticeFeedback',body:practiceSchema,status:202,handler:ctx=>school(ctx,(tx,a)=>requestPractice(tx,a,ctx.request,config,id(ctx),ctx.body))});
  add({method:'GET',path:'/api/v1/schools/:tenant/practice-checks/:id',operation:'practiceFeedbackResult',handler:ctx=>school(ctx,(tx,a)=>practiceResult(tx,a,config,id(ctx)))});
  add({method:'PUT',path:'/api/v1/schools/:tenant/workspaces/:id',operation:'saveWorkspace',body:workspaceSaveSchema,handler:ctx=>school(ctx,(tx,a)=>saveWorkspace(tx,a,ctx.request,config,id(ctx),ctx.body))});
  add({method:'POST',path:'/api/v1/schools/:tenant/workspaces/:id/hints',operation:'requestHint',body:z.object({id:z.string().min(1).max(100)}).strict(),handler:ctx=>school(ctx,(tx,a)=>requestHint(tx,a,config,id(ctx),(ctx.body as {id:string}).id))});
  add({method:'POST',path:'/api/v1/schools/:tenant/assignments/:id/submissions',operation:'submitAssignment',body:submissionSchema,status:201,handler:ctx=>school(ctx,(tx,a)=>submitWorkspace(tx,a,ctx.request,config,id(ctx),ctx.body))});
  add({method:'GET',path:'/api/v1/schools/:tenant/assignments/:id/submissions',operation:'assignmentSubmissions',handler:ctx=>school(ctx,(tx,a)=>{const p=page(ctx);return listSubmissions(tx,a,id(ctx),p.limit,p.after);})});
  add({method:'GET',path:'/api/v1/schools/:tenant/submissions/:id',operation:'submissionResult',handler:ctx=>school(ctx,(tx,a)=>getSubmission(tx,a,config,id(ctx)))});
  add({method:'PUT',path:'/api/v1/schools/:tenant/submissions/:id/review',operation:'reviewGrade',body:gradeReviewSchema,handler:ctx=>school(ctx,(tx,a)=>reviewSubmission(tx,a,ctx.request,config,id(ctx),ctx.body))});
  add({method:'POST',path:'/api/v1/schools/:tenant/submissions/:id/regrade',operation:'regradeSubmission',body:regradeSchema,status:202,handler:ctx=>school(ctx,(tx,a)=>regradeSubmission(tx,a,ctx.request,config,id(ctx),ctx.body))});
  add({method:'GET',path:'/api/v1/schools/:tenant/submissions/:id/artifact',operation:'submissionArtifact',handler:ctx=>school(ctx,async(tx,a)=>{const {submission}=await submissionAccess(tx,a,id(ctx));return {artifact:await readArtifact(config,a.tenantId,submission.workspace_digest)};})});
  add({method:'GET',path:'/api/v1/schools/:tenant/submissions/:id/regrade-revisions',operation:'regradeRevisions',handler:ctx=>school(ctx,async(tx,a)=>{
    const {submission}=await submissionAccess(tx,a,id(ctx),true),p=page(ctx);
    const rows=await tx.query<{id:string}>(`SELECT r.id,r.number,r.engine_build,r.published_at,(b.digest IS NOT NULL) AS available FROM lab_revisions r
      JOIN lab_revisions original ON original.tenant_id=r.tenant_id AND original.lab_id=r.lab_id LEFT JOIN grading_builds b ON b.digest=r.engine_build
      WHERE original.tenant_id=$1 AND original.id=$2 AND ($3::uuid IS NULL OR r.id>$3) ORDER BY r.id LIMIT $4`,[a.tenantId,submission.lab_revision_id,p.after??null,p.limit+1]);
    const items=rows.rows.slice(0,p.limit);return {items,next:rows.rows.length>p.limit?items.at(-1)!.id:null};
  })});
  add({method:'GET',path:'/api/v1/schools/:tenant/submissions/:id/history',operation:'gradeHistory',handler:ctx=>school(ctx,async(tx,a)=>{
    await submissionAccess(tx,a,id(ctx),true);const p=page(ctx);
    const rows=await tx.query<{id:string}>('SELECT id,generation,lab_revision_id,engine_build,needs_review,created_at FROM grade_results WHERE tenant_id=$1 AND submission_id=$2 AND ($3::uuid IS NULL OR id>$3) ORDER BY id LIMIT $4',[a.tenantId,id(ctx),p.after??null,p.limit+1]);
    const items=rows.rows.slice(0,p.limit);return {items,next:rows.rows.length>p.limit?items.at(-1)!.id:null};
  })});
  add({method:'GET',path:'/api/v1/schools/:tenant/submissions/:id/reviews',operation:'gradeReviewHistory',handler:ctx=>school(ctx,async(tx,a)=>{
    await submissionAccess(tx,a,id(ctx),true);const p=page(ctx);
    const rows=await tx.query<{id:string}>('SELECT id,revision,editor_id,reason,manual_scores,override_percent,created_at FROM grade_reviews WHERE tenant_id=$1 AND submission_id=$2 AND ($3::uuid IS NULL OR id>$3) ORDER BY id LIMIT $4',[a.tenantId,id(ctx),p.after??null,p.limit+1]);
    const items=rows.rows.slice(0,p.limit);return {items,next:rows.rows.length>p.limit?items.at(-1)!.id:null};
  })});
}
