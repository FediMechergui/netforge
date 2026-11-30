import type {SecurityCommand} from '../contracts/security.js';
import {rangeInputBudget} from './range-schema.js';
import {securityCommandSchema} from './command-schema.js';

export {securityCommandSchema};
export function parseSecurityCommand(value:unknown):SecurityCommand{rangeInputBudget(value);return securityCommandSchema.parse(value);}
