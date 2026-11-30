import {buildSchema,parse as parseDocument,validate,execute,Kind,type SelectionSetNode,type FragmentDefinitionNode} from 'graphql';
import {z} from 'zod';
import type {Transaction,TenantIdentity} from '../db.ts';
import type {PlatformConfig} from '../config.ts';
import {ApiError} from '../errors.ts';
import {parse,uuidSchema} from '../http.ts';
import {learnerReport,classReport,labReport,commandSequence,reportSchema} from './reports.ts';

export const analyticsGraphqlBody=z.object({query:z.string().min(1).max(20000),variables:z.record(z.string(),z.unknown()).optional(),operationName:z.string().max(100).optional()}).strict();
export const analyticsSchema=buildSchema(`
  type Window {days:Int! requestedDays:Int! from:String! through:String! limited:Boolean! attemptLimit:Int! revisionLimit:Int! skippedRevisions:Boolean! activityLimited:Boolean! workspaceLimit:Int! collectionEnabled:Boolean!}
  type Parameters {prior:Float! learn:Float! guess:Float! slip:Float!}
  type Model {name:String! parameters:Parameters! calibrated:Boolean! correctThreshold:Float! sharedAttempts:String! objectiveIdentity:String! source:String! cohortAggregate:String}
  type Objective {key:String! id:String! description:String! labId:ID! labTitle:String! correct:Int! shared:Int! estimate:Float observations:Int! observedStudents:Int belowThreshold:Int}
  type Task {key:String! title:String! labTitle:String! revision:Int! attempts:Int! missed:Int!}
  type Misconception {tag:String! count:Int!}
  type Command {label:String! count:Float! errors:Float!}
  type Activity {activeSeconds:Float! hints:Float! openedWorkspaces:Float! commands:[Command!]!}
  type Distribution {count:Int! min:Float p25:Float median:Float p75:Float p90:Float max:Float}
  type Learner {window:Window! model:Model! attempts:Int! reviewed:Int! pending:Int! sharedAttempts:Int! summaryLimited:Boolean! objectives:[Objective!]! tasks:[Task!]! misconceptions:[Misconception!]! activity:Activity! timeDistribution:Distribution! notes:[String!]!}
  type Student {user_id:ID! display_name:String! state:String! summaryLimited:Boolean! attempts:Int! reviewed:Int! pending:Int! sharedAttempts:Int! activeSeconds:Float! objectives:[Objective!]! tasks:[Task!]! misconceptions:[Misconception!]!}
  type ClassIdentity {id:ID! name:String!}
  type Reteach {key:String! description:String! labTitle:String! observedStudents:Int! belowThreshold:Int!}
  type Classroom {classroom:ClassIdentity! window:Window! model:Model! students:[Student!]! activity:Activity! objectives:[Objective!]! tasks:[Task!]! misconceptions:[Misconception!]! summaryLimited:Boolean! reteach:[Reteach!]! next:ID scope:String!}
  type Discrimination {value:Float count:Int! reason:String}
  type PilotTask {id:ID! title:String! passed:Int! observed:Int! discrimination:Discrimination!}
  type Pilot {id:ID! number:Int! title:String! independentLearners:Int! startedLearners:Int! completedLearners:Int! completionRate:Float passRate:Float timeDistribution:Distribution! suggestedMinutes:Int tasks:[PilotTask!]! suggestions:[String!]!}
  type LabIdentity {id:ID! title:String!}
  type Lab {lab:LabIdentity! window:Window! pilots:[Pilot!]! misconceptions:[Misconception!]! scope:String!}
  type CommandEvent {id:ID! label:String! error_code:String occurred_at:String! workspace_id:ID!}
  type Commands {items:[CommandEvent!]! next:ID redaction:String!}
  type Query {
    learner(days:Int=90,classId:ID,assignmentId:ID):Learner
    classroom(id:ID!,days:Int=90,assignmentId:ID,after:ID):Classroom
    lab(id:ID!,days:Int=90,revisionId:ID):Lab
    commands(classId:ID!,userId:ID!,days:Int=90,assignmentId:ID,before:ID):Commands
  }
`);

export const commandCursor=z.string().regex(/^[1-9][0-9]{0,18}$/).refine(value=>BigInt(value)<=9223372036854775807n).optional();
export async function analyticsGraphql(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,input:unknown){
  const body=parse(analyticsGraphqlBody,input);
  let document;
  try{document=parseDocument(body.query,{maxTokens:4000});}catch{throw new ApiError(400,'graphql_syntax','Use a valid GraphQL query with at most 4,000 tokens.');}
  // Bound nesting before validation, then expand fragments within a hard budget before execution.
  const fragments=new Map<string,FragmentDefinitionNode>();let operations=0;
  for(const definition of document.definitions){
    if(definition.kind===Kind.FRAGMENT_DEFINITION)fragments.set(definition.name.value,definition);
    else if(definition.kind===Kind.OPERATION_DEFINITION){operations++;if(definition.operation!=='query')throw new ApiError(400,'graphql_read_only','Analytics supports queries only.');}
    else throw new ApiError(400,'graphql_query_required','Supply an analytics query.');
  }
  if(operations!==1)throw new ApiError(400,'graphql_operation_limit','Supply one operation per request.');
  let fields=0,roots=0,steps=0;
  function budget(selection:SelectionSetNode,depth:number,expansion:number){
    if(depth>10||expansion>20)throw new ApiError(400,'graphql_complexity','This query exceeds the analytics depth limit.');
    for(const node of selection.selections){
      if(++steps>500)throw new ApiError(400,'graphql_complexity','This query exceeds the analytics expansion limit.');
      if(node.kind===Kind.FIELD){
        if(++fields>250||depth===1&&++roots>3)throw new ApiError(400,'graphql_complexity','Request at most three reports and 250 expanded fields.');
        // General introspection can multiply nested lists. A bounded SDL endpoint is provided instead.
        if(node.name.value==='__schema'||node.name.value==='__type')throw new ApiError(400,'graphql_schema_endpoint','Read the analytics schema endpoint for schema discovery.');
        if(node.selectionSet)budget(node.selectionSet,depth+1,expansion);
      }else if(node.kind===Kind.INLINE_FRAGMENT)budget(node.selectionSet,depth,expansion+1);
      else{const fragment=fragments.get(node.name.value);if(fragment)budget(fragment.selectionSet,depth,expansion+1);}
    }
  }
  const operation=document.definitions.find(d=>d.kind===Kind.OPERATION_DEFINITION)!;
  if(operation.kind===Kind.OPERATION_DEFINITION)budget(operation.selectionSet,1,0);
  const errors=validate(analyticsSchema,document,undefined,{maxErrors:10});
  if(errors.length)return {errors:errors.map(error=>({message:error.message,locations:error.locations,extensions:{code:'GRAPHQL_VALIDATION_FAILED'}}))};
  const query=(args:Record<string,unknown>)=>parse(reportSchema,Object.fromEntries(Object.entries(args).filter(([,value])=>value!==null)));
  const rootValue={
    learner:(args:Record<string,unknown>)=>learnerReport(tx,actor,config,query(args)),
    classroom:({id,...args}:Record<string,unknown>)=>classReport(tx,actor,config,parse(uuidSchema,id),query(args)),
    lab:({id,...args}:Record<string,unknown>)=>labReport(tx,actor,config,parse(uuidSchema,id),query(args)),
    commands:({classId,userId,before,...args}:Record<string,unknown>)=>commandSequence(tx,actor,parse(uuidSchema,classId),parse(uuidSchema,userId),query(args),parse(commandCursor,before??undefined)),
  };
  const result=await execute({schema:analyticsSchema,document,rootValue,variableValues:body.variables,operationName:body.operationName});
  return {...result,...(result.errors?{errors:result.errors.map(error=>({message:error.originalError instanceof ApiError?error.originalError.message:error.originalError?'This analytics report could not be read.':error.message,path:error.path,locations:error.locations,extensions:{code:error.originalError instanceof ApiError?error.originalError.code:'GRAPHQL_EXECUTION_FAILED'}}))}:{})};
}
