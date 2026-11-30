export interface SecurityOperationsObjective {
  readonly id: string;
  readonly text: string;
  readonly course: 'cyberops';
  readonly lesson: string;
  readonly lab: string;
  readonly task: string;
  readonly prerequisites: readonly string[];
  readonly fidelity: 'simulated';
}

const objective = (id: string, text: string, lesson: string, lab: string, task: string, prerequisites: readonly string[] = []): SecurityOperationsObjective => ({
  id, text, course: 'cyberops', lesson, lab, task, prerequisites, fidelity: 'simulated',
});

export const SECURITY_OPERATIONS_OBJECTIVES: readonly SecurityOperationsObjective[] = [
  objective('P4.SOC.linux.process-tree', 'Stop the unauthorized loader and its child process.', 'security-operations-linux-processes', 'soc-linux-processes', 'contain-tree'),
  objective('P4.SOC.linux.scheduled-entry', 'Remove the fixture scheduled job so it cannot run again.', 'security-operations-linux-processes', 'soc-linux-processes', 'remove-persistence', ['P4.SOC.linux.process-tree']),
  objective('P4.SOC.linux.timeline', 'Correlate the job, parent, child, and containment event order.', 'security-operations-linux-processes', 'soc-linux-processes', 'correlate-events', ['P4.SOC.linux.process-tree']),
  objective('P4.SOC.linux.availability', 'Preserve the approved portal service and its listener.', 'security-operations-linux-processes', 'soc-linux-processes', 'preserve-service', ['P4.SOC.linux.process-tree']),
  objective('P4.SOC.windows.process-tree', 'Stop the unauthorized loader and its child process.', 'security-operations-windows-events', 'soc-windows-events', 'contain-tree'),
  objective('P4.SOC.windows.scheduled-entry', 'Remove the fixture scheduled task so it cannot run again.', 'security-operations-windows-events', 'soc-windows-events', 'remove-persistence', ['P4.SOC.windows.process-tree']),
  objective('P4.SOC.windows.timeline', 'Correlate the task, parent, child, and containment event order.', 'security-operations-windows-events', 'soc-windows-events', 'correlate-events', ['P4.SOC.windows.process-tree']),
  objective('P4.SOC.windows.availability', 'Preserve the approved portal service and its listener.', 'security-operations-windows-events', 'soc-windows-events', 'preserve-service', ['P4.SOC.windows.process-tree']),
  objective('P4.SOC.capture.service', 'Enable a controlled HTTP fixture page for packet analysis.', 'security-operations-session-reconstruction', 'soc-session-reconstruction', 'enable-fixture-service'),
  objective('P4.SOC.capture.reconstruct', 'Reconstruct the client request and server response from captured TCP payload.', 'security-operations-session-reconstruction', 'soc-session-reconstruction', 'reconstruct-session', ['P4.SOC.capture.service']),
  objective('P4.SOC.capture.limits', 'Identify internal sequence gaps and explain limits on claims about capture completeness.', 'security-operations-session-reconstruction', 'soc-session-reconstruction', 'interpret-capture-limits', ['P4.SOC.capture.reconstruct']),
  objective('P4.SOC.flow.service', 'Prepare an authorized simulated web service as a repeatable baseline workload.', 'security-operations-flow-baseline', 'soc-flow-baseline', 'enable-fixture-service'),
  objective('P4.SOC.flow.directional-counters', 'Compare captured forward and reverse flow tuples, packet counts, bytes and time boundaries.', 'security-operations-flow-baseline', 'soc-flow-baseline', 'compare-directions', ['P4.SOC.flow.service']),
];
