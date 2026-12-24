import type { LabStatus, LabTrafficTrial } from '@netforge/engine';

export interface TrafficSummary {
  lab: string;
  checkedAt: number;
  bluePoints: number;
  total: number;
  redPoints: number;
  drillTotal: number;
  blocked: number;
  served: number;
  serviceTotal: number;
  unverified: number;
  trials: LabTrafficTrial[];
}

/** Keep the export independent of the lab document, solution and private grading feedback. */
export function trafficSummary(status: LabStatus): TrafficSummary | null {
  const trials = status.results.flatMap(row => row.assertions.flatMap(a => a.trial ? [{ ...a.trial }] : []));
  if (!trials.length) return null;
  const drill = trials.filter(t => t.workload === 'red');
  const service = trials.filter(t => t.workload === 'service');
  return {
    lab: status.lab, checkedAt: status.checkedAt, bluePoints: status.score, total: status.total,
    redPoints: drill.filter(t => t.outcome === 'served' || t.outcome === 'reached').length,
    drillTotal: drill.length, blocked: drill.filter(t => t.outcome === 'blocked').length,
    served: service.filter(t => t.outcome === 'served').length, serviceTotal: service.length,
    unverified: trials.filter(t => t.outcome === 'unverified').length, trials,
  };
}
