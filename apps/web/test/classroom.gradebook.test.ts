import { describe,it,expect } from 'vitest';
import { csvCell,gradebookCsv } from '../src/classroom/Gradebook';
import type { GradebookRow } from '../src/classroom/assessment-types';

describe('gradebook export',()=>{
  it('quotes embedded delimiters and neutralizes formula prefixes after whitespace or controls',()=>{
    expect(csvCell('A,"B"\nC')).toBe('"A,""B""\nC"');
    for(const text of ['=2+2',' +CMD','\t@SUM(1)','\r-1','\u0000=NOW()'])expect(csvCell(text)).toBe('"\''+text+'"');
    expect(csvCell(0)).toBe('"0"');expect(csvCell(null)).toBe('""');
  });
  it('exports unsubmitted learners and distinguishes pending evidence from an earned zero',()=>{
    const score={automaticPoints:0,manualPoints:0,totalPoints:10,hintPenalty:0,attemptPenalty:0,latePenalty:0,timeBonus:0,percent:0,needsReview:false};
    const rows:GradebookRow[]=[{user_id:'first',display_name:'First learner',state:'active',attempts:1,pending:0,selected:{id:'attempt',attempt:1,submitted_at:'2026-11-25T00:00:00Z',status:'complete',score,tasks:[{id:'a',title:'Task',points:0,total:10,pending:false,objectives:['o']}],objectives:[{id:'o',description:'Objective',points:0,total:10,pending:true}]}},{user_id:'second',display_name:'Second learner',state:'active',attempts:0,pending:0,selected:null}];
    const csv=gradebookCsv(rows);expect(csv).toContain('"Task","Task","0","10"');expect(csv).toContain('"Objective","Objective","Pending","10"');expect(csv).toContain('"Second learner"');expect(csv).toContain('"No submission"');
  });
});
