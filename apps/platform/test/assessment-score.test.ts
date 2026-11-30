import { describe,expect,it } from 'vitest';
import { assignmentSchema,calculateScore } from '../src/assessment-schema.ts';

const policy=assignmentSchema.parse({title:'Practice',labRevisionId:'10000000-0000-4000-8000-000000000001'});
const base={policy,automaticTasks:[{id:'network',points:80}],manualRubric:[{id:'explain',points:20}],manualScores:[{criterion:'explain',points:15}],overridePercent:null,hintPenalty:5,attempt:1,startedAt:'2026-11-25T09:00:00Z',submittedAt:'2026-11-25T09:10:00Z',
  grade:{score:80,total:80,results:[{task:'network',pass:true,points:80,assertions:[{index:0,pass:true},{index:1,pass:true}]}]}};
describe('assessment scoring policy',()=>{
  it('combines automatic and rubric points and charges hints',()=>{expect(calculateScore(base)).toMatchObject({automaticPoints:80,manualPoints:15,totalPoints:100,hintPenalty:5,percent:90,needsReview:false});});
  it('uses possible task points for partial credit, even when the engine gives a failed task zero',()=>{
    const grade={score:0,total:80,results:[{task:'network',pass:false,points:0,assertions:[{index:0,pass:true},{index:1,pass:false}]}]};
    expect(calculateScore({...base,grade,policy:{...policy,partialCredit:true}})).toMatchObject({automaticPoints:40,percent:50});
    expect(calculateScore({...base,grade})).toMatchObject({automaticPoints:0,percent:10});
  });
  it('keeps missing runtime evidence and unscored manual criteria in review',()=>{
    expect(calculateScore({...base,grade:{...base.grade,review:true}})).toMatchObject({percent:null,needsReview:true});
    expect(calculateScore({...base,manualScores:[]})).toMatchObject({percent:null,needsReview:true});
    expect(calculateScore({...base,manualScores:[],overridePercent:0})).toMatchObject({percent:0,needsReview:false});
  });
  it('uses submission timestamps and bounds all penalties and bonuses',()=>{
    const assessed=calculateScore({...base,attempt:2,policy:{...policy,dueAt:'2026-11-25T09:05:00Z',latePenaltyPercent:10,attemptPenaltyPercent:5,timeLimitMinutes:20,timeBonusPercent:10}});
    expect(assessed).toMatchObject({latePenalty:10,attemptPenalty:5,timeBonus:5,percent:80});
    expect(calculateScore({...base,attempt:99,policy:{...policy,attemptPenaltyPercent:100}}).percent).toBe(0);
    expect(()=>assignmentSchema.parse({...policy,feedback:'after-close'})).toThrow();
    expect(()=>assignmentSchema.parse({...policy,opensAt:'2026-11-26T09:00:00Z',closesAt:'2026-11-25T09:00:00Z'})).toThrow();
  });
});
