import { z } from 'zod';

const identifier=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/);
const line=z.string().trim().min(1).max(1000);
export const manualCriterionSchema=z.object({id:identifier,title:line,description:z.string().max(4000),points:z.number().int().min(1).max(1000),objective:identifier.optional()}).strict();
export const contentSchema=z.object({
  document:z.unknown(),
  solution:z.unknown().optional(),
  solutionEvidence:z.unknown().optional(),
  labType:z.enum(['guided','build','troubleshoot','design','challenge','concept','cyber-range']).default('guided'),
  objectives:z.array(z.object({id:identifier,description:line}).strict()).max(100).default([]),
  taskObjectives:z.record(identifier,z.array(identifier).max(100)).default({}),
  manualRubric:z.array(manualCriterionSchema).max(100).default([]),
  attachments:z.array(z.object({title:line,url:z.string().url().max(2000).refine(v=>{const u=new URL(v);return u.protocol==='https:'&&!u.username&&!u.password;},'Use an HTTPS link without credentials.'),alternative:z.string().trim().min(1).max(2000)}).strict()).max(30).default([]),
  hints:z.array(z.object({id:identifier,task:identifier,text:z.string().trim().min(1).max(4000),penalty:z.number().int().min(0).max(1000).default(0)}).strict()).max(300).default([]),
  difficulty:z.enum(['beginner','intermediate','advanced']).default('beginner'),
  estimatedMinutes:z.number().int().min(1).max(1440).default(30),
}).strict();
export type LabContent=z.infer<typeof contentSchema>;
export const labCreateSchema=z.object({title:z.string().trim().min(1).max(160),content:contentSchema}).strict();
export const labUpdateSchema=labCreateSchema.extend({archived:z.boolean().default(false)}).strict();
export interface ValidationReport {
  ready:boolean;issues:string[];warnings:string[];
  initial:{score:number;total:number;results:unknown[]};
  solution:{score:number;total:number;results:unknown[]}|null;
  manualPoints:number;
}
