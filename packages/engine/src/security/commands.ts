import {z} from 'zod';
import type {SecurityCommand} from '../contracts/security.js';
import {rangeInputBudget} from './range-schema.js';

const id=z.string().min(1).max(100).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/);
export const securityCommandSchema=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('endpoint-command'),device:id,principal:id,command:z.string().max(4096),cwd:z.string().min(1).max(512).optional()}).strict(),
  z.object({kind:z.literal('range.accept'),actor:id,version:z.number().int().min(1).max(1_000_000),confirmation:z.boolean()}).strict(),
  z.object({kind:z.literal('range.start'),actor:id,family:id,source:id,target:id,input:z.unknown()}).strict(),
  z.object({kind:z.literal('range.cancel'),actor:id,action:z.number().int().min(1).max(1000)}).strict(),
  z.object({kind:z.literal('range.pause'),actor:id,paused:z.boolean()}).strict(),
]);
export function parseSecurityCommand(value:unknown):SecurityCommand{rangeInputBudget(value);return securityCommandSchema.parse(value);}
