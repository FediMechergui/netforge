import {beforeEach,describe,expect,it,vi} from 'vitest';
import {learnerReport} from '../src/analytics/reports.ts';
import {readArtifact} from '../src/artifacts.ts';
import {assignmentSchema} from '../src/assessment-schema.ts';
import type {Transaction,TenantIdentity} from '../src/db.ts';
import type {PlatformConfig} from '../src/config.ts';

vi.mock('../src/artifacts.ts',()=>({readArtifact:vi.fn()}));
const actor={tenantId:'10000000-0000-4000-8000-000000000001',userId:'20000000-0000-4000-8000-000000000003',role:'student',sessionHash:'fixture',mfa:false} as TenantIdentity;
const policy=assignmentSchema.parse({title:'Bounded report',labRevisionId:'30000000-0000-4000-8000-000000000001'});
function attempt(index:number,privateDigest:string,visible=true){return {id:'attempt-'+index,user_id:actor.userId,display_name:'Learner',subject_id:'subject',shared:false,submitted_at:new Date().toISOString(),started_at:new Date().toISOString(),hint_penalty:0,attempt:1,policy,assignment_policy:{...policy,feedback:visible?'immediate':'manual'},assignment_id:'assignment',assignment_title:'Assignment',workspace_id:'workspace',class_id:'class',can_manage:false,lab_revision_id:privateDigest,lab_id:privateDigest,revision_title:privateDigest,revision_number:1,private_digest:privateDigest,status:'complete',result:{score:1,total:1,results:[{task:'a',points:1,pass:true,assertions:[{index:0,pass:true}]}]},static_result:null,needs_review:false,manual_scores:null,override_percent:null};}
function database(rows:unknown[]){return {query:vi.fn(async(sql:string)=>({rows:sql.startsWith('SELECT settings,')?[{settings:{analytics:true},settings_revision:1}]:sql.includes('FROM learning_attempts')?rows:[]}))} as unknown as Transaction;}
beforeEach(()=>{vi.mocked(readArtifact).mockReset();vi.mocked(readArtifact).mockImplementation(async()=>({document:{tasks:[{id:'a',title:'Task',points:1}]},manualRubric:[],objectives:[{id:'identity',description:'Configure identity'}],taskObjectives:{a:['identity']},estimatedMinutes:5}));});
describe('bounded analytics projections',()=>{
  it('limits artifact reads across many revisions and labels the resulting partial sample',async()=>{
    const data=await learnerReport(database(Array.from({length:1001},(_,index)=>attempt(index,'revision-'+index%40))),actor,{} as PlatformConfig,{days:90});
    expect(readArtifact).toHaveBeenCalledTimes(32);expect(data.window).toMatchObject({limited:true,revisionLimit:32,skippedRevisions:true,attemptLimit:1000});expect(data.reviewed).toBe(800);expect(data.objectives).toHaveLength(32);
  });
  it('does not open private lab artifacts for a large withheld-results report',async()=>{
    const data=await learnerReport(database(Array.from({length:1001},(_,index)=>attempt(index,'private-'+index,false))),actor,{} as PlatformConfig,{days:30});
    expect(readArtifact).not.toHaveBeenCalled();expect(data).toMatchObject({pending:1000,reviewed:0,objectives:[],tasks:[],misconceptions:[]});expect(data.window.limited).toBe(true);
  });
  it('reuses small grading metadata and bounds distinct objective output without treating omitted evidence as absent',async()=>{
    vi.mocked(readArtifact).mockImplementation(async()=>({document:{tasks:[{id:'a',title:'Task',points:1}]},manualRubric:[],objectives:Array.from({length:100},(_,i)=>({id:'objective-'+i,description:'Objective '+i})),taskObjectives:{a:Array.from({length:100},(_,i)=>'objective-'+i)},estimatedMinutes:5}));
    const data=await learnerReport(database(Array.from({length:12},(_,index)=>attempt(index,'revision-'+index%3))),actor,{} as PlatformConfig,{days:90});
    expect(readArtifact).toHaveBeenCalledTimes(3);expect(data.summaryLimited).toBe(true);expect(data.objectives).toHaveLength(200);expect(data.objectives.every(o=>o.observations===4)).toBe(true);
  });
});
