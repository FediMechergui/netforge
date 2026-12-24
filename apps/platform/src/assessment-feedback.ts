import type { LabDocument } from '../../../packages/engine/src/contracts/lab-document.js';
import type { AutomaticGrade } from './assessment-schema.ts';

/** Learners receive authored feedback; raw evaluator diagnostics can reveal hidden expected values. */
export function learnerFeedback(grade:AutomaticGrade,document:LabDocument):AutomaticGrade {
  // Instructor-only grading probes may name private paths and labels.
  return {...grade,results:grade.results.map(({misconception:_,...result})=>({...result,assertions:result.assertions.map(({trial: _trial,...assertion})=>({
    ...assertion,detail:document.tasks.find(task=>task.id===result.task)?.assertions[assertion.index]?.feedback??(assertion.status?'This check needs instructor review.':assertion.pass?'Check passed.':'This check is not yet passing.'),
  }))}))};
}
