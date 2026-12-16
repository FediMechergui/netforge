import { z } from 'zod';
import type { IncidentState } from '../contracts/security.js';

export const incidentId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/);
const states = ['open', 'investigating', 'escalated', 'resolved', 'benign'] as const;
export const reviewSchema = z.object({
  at: z.number().int().nonnegative().safe(),
  state: z.enum(states),
  confidence: z.enum(['low', 'medium', 'high']),
  finding: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
  note: z.string().min(12).max(240).regex(/^[^\u0000-\u001f\u007f]+$/).refine(text => text.trim() === text),
  ids: z.array(z.string().regex(/^[A-Za-z0-9._-]{1,48}$/)).min(1).max(16).refine(ids => new Set(ids).size === ids.length),
}).strict();

export function canReview(previous: IncidentState | undefined, next: IncidentState): boolean {
  if (!previous) return next === 'open';
  if (previous === 'investigating') return next !== 'open';
  return next === 'investigating';
}

export const incidentsSchema = z.array(z.object({
  id: incidentId,
  owner: z.string().min(1).max(64),
  log: z.string().min(1).max(512),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  history: z.array(reviewSchema).min(1).max(16).refine(rows => rows.every((row, i) =>
    canReview(rows[i - 1]?.state, row.state) && (rows[i - 1]?.at ?? 0) <= row.at)),
}).strict()).max(24).refine(rows => new Set(rows.map(row => JSON.stringify([row.owner, row.id]))).size === rows.length);
