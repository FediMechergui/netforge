import { incidentLessonId, incidentLessons, incidentTasks } from './incident-lessons.js';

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
  ...incidentLessons.flatMap(lesson => incidentTasks.map((task, index) => {
    const prefix = 'P4.SOC.' + lesson.slug + '.';
    return objective(prefix + task, lesson.objectives[index]!, incidentLessonId(lesson.slug), 'soc-' + lesson.slug, task,
      index ? [prefix + incidentTasks[index - 1]] : ['P4.SOC.correlate.timeline']);
  })),
  objective('P4.SOC.search.filter', 'Select the correct event-time window and normalized fields.', 'security-operations-log-query', 'soc-log-query', 'filter'),
  objective('P4.SOC.search.repeat', 'Save and reproduce a bounded search.', 'security-operations-log-query', 'soc-log-query', 'repeat', ['P4.SOC.search.filter']),
  objective('P4.SOC.search.report', 'Report the original observations and account.', 'security-operations-log-query', 'soc-log-query', 'report', ['P4.SOC.search.repeat']),
  objective('P4.SOC.correlate.identity', 'Link identity and process observations through the session.', 'security-operations-correlate', 'soc-correlate', 'identity', ['P4.SOC.search.filter']),
  objective('P4.SOC.correlate.network', 'Connect the process and resolver to the relevant host and peer.', 'security-operations-correlate', 'soc-correlate', 'network', ['P4.SOC.correlate.identity']),
  objective('P4.SOC.correlate.timeline', 'Place the original observations in order and qualify the conclusion.', 'security-operations-correlate', 'soc-correlate', 'timeline', ['P4.SOC.correlate.network']),
  objective('P4.SOC.evidence.collect', 'Hash and acquire an intact evidence source.', 'security-operations-evidence', 'soc-evidence', 'collect'),
  objective('P4.SOC.evidence.custody', 'Annotate provenance and transfer custody to a named account.', 'security-operations-evidence', 'soc-evidence', 'custody', ['P4.SOC.evidence.collect']),
  objective('P4.SOC.evidence.archive', 'Export the original and verify its custody manifest.', 'security-operations-evidence', 'soc-evidence', 'archive', ['P4.SOC.evidence.custody']),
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
  objective('P4.SOC.ipfix.baseline', 'Prepare the authorized inventory service before capturing the exchange.', 'security-operations-ipfix-template', 'soc-ipfix-template', 'prepare-service'),
  objective('P4.SOC.ipfix.template', 'Read the IPv4 TCP template fields and verify that template 256 arrives before its data set.', 'security-operations-ipfix-template', 'soc-ipfix-template', 'inspect-template'),
  objective('P4.SOC.ipfix.records', 'Decode forward and reverse TCP IPFIX records with the expected observation domain and counters.', 'security-operations-ipfix-template', 'soc-ipfix-template', 'inspect-template', ['P4.SOC.ipfix.template']),
  objective('P4.SOC.ipfix.octets', 'Distinguish IP octet counters from captured frame bytes and explain which data the export omits.', 'security-operations-ipfix-template', 'soc-ipfix-template', 'inspect-template', ['P4.SOC.ipfix.records']),
  objective('P4.SOC.ipfix.remote-fixture', 'Serve the authorized HTTP fixture from the remote collector router.', 'security-operations-ipfix-export', 'soc-router-export', 'prepare-service'),
  objective('P4.SOC.ipfix.exporter', 'Configure a named router exporter for the remote collector and observation domain.', 'security-operations-ipfix-export', 'soc-router-export', 'configure-exporter', ['P4.SOC.ipfix.remote-fixture']),
  objective('P4.SOC.ipfix.sampling', 'Attach ingress monitors on the request and response paths with a deterministic sample interval.', 'security-operations-ipfix-export', 'soc-router-export', 'configure-exporter', ['P4.SOC.ipfix.exporter']),
  objective('P4.SOC.ipfix.transport', 'Verify sampled bidirectional flow records arrive through simulated UDP and decode at the configured remote collector.', 'security-operations-ipfix-export', 'soc-router-export', 'verify-transport', ['P4.SOC.ipfix.exporter', 'P4.SOC.ipfix.sampling']),
];
