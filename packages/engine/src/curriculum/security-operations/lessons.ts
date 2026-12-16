import type { CourseModule } from '../../contracts/curriculum.js';
import { incidentLessonId, incidentLessons } from './incident-lessons.js';

export const SECURITY_OPERATIONS_MODULES: readonly CourseModule[] = [
  {
    id: 'security-operations-endpoint-triage',
    title: 'Endpoint process triage',
    summary: 'Build an evidence-backed process timeline on both Linux and Windows fixtures while preserving required service.',
    lessons: [
      {
        id: 'security-operations-linux-processes',
        title: 'Trace a Linux scheduled process tree',
        outcome: 'Correlate process and journal records, remove a scheduled fixture, stop its parent and child, and verify the portal remains available.',
        theory: '', lab: 'soc-linux-processes', estimatedMinutes: 22, topic: 'Linux process triage',
      },
      {
        id: 'security-operations-windows-events',
        title: 'Reconstruct a Windows process event sequence',
        outcome: 'Correlate Windows event and process views, remove the scheduled fixture, stop its parent and child, and verify the portal remains available.',
        theory: '', lab: 'soc-windows-events', estimatedMinutes: 22, topic: 'Windows event triage',
      },
      {
        id: 'security-operations-session-reconstruction',
        title: 'Reconstruct a captured TCP conversation',
        outcome: 'Use real simulated frames to reconstruct an HTTP exchange, detect internal TCP sequence gaps, and explain the limits of capture completeness.',
        theory: '', lab: 'soc-session-reconstruction', estimatedMinutes: 25, topic: 'Capture and session reconstruction',
      },
    ],
  },
  {
    id: 'security-operations-flow-baselines',
    title: 'Traffic flow baselines',
    summary: 'Use captured directional flow summaries to compare endpoints, transport ports, packet volume, bytes, and time.',
    lessons: [
      {
        id: 'security-operations-flow-baseline',
        title: 'Establish a directional flow baseline',
        outcome: 'Capture a real simulated web exchange, compare both directional five-tuples and counters, and distinguish local capture summaries from exported telemetry.',
        theory: '', lab: 'soc-flow-baseline', estimatedMinutes: 24, topic: 'Flow-based traffic baselines',
      },
      {
        id: 'security-operations-ipfix-template',
        title: 'Read an IPFIX template and data record',
        outcome: 'Encode captured IPv4 TCP flow counters as IPFIX v10 Template and Data messages, validate the observation domain and sequence, and inspect the collector’s decoded records.',
        theory: '', lab: 'soc-ipfix-template', estimatedMinutes: 28, topic: 'IPFIX templates and collection',
      },
      {
        id: 'security-operations-ipfix-export',
        title: 'Export sampled router flows to a collector',
        outcome: 'Configure ingress flow monitoring, deterministic sampling and idle expiry, then verify real IPFIX template and data messages over simulated UDP at a remote collector.',
        theory: '', lab: 'soc-router-export', estimatedMinutes: 32, topic: 'Router flow export and sampling',
      },
      {
        id: 'security-operations-evidence', title: 'Preserve a log across a custody handoff',
        outcome: 'Compare an original with its receipt, transfer custody between named accounts and verify the exported case file.',
        theory: '', lab: 'soc-evidence', estimatedMinutes: 25, topic: 'Evidence handling',
      },
    ],
  },
  {
    id: 'security-operations-investigations', title: 'Log investigation',
    summary: 'Search the original records, reconstruct the sequence and hand off a finding another analyst can reproduce.',
    lessons: [
      { id: 'security-operations-log-query', title: 'Save a search for refused sign-ins',
        outcome: 'Select the correct records across a late collector upload, save a repeatable search and hand off the original record IDs.',
        theory: '', lab: 'soc-log-query', estimatedMinutes: 24, topic: 'Normalized logs and saved searches' },
      { id: 'security-operations-correlate', title: 'Reconstruct a four-source timeline',
        outcome: 'Use session, process and network identifiers to connect four observations and explain the limit of flow attribution.',
        theory: '', lab: 'soc-correlate', estimatedMinutes: 28, topic: 'Cross-source correlation' },
    ],
  },
  {
    id: 'security-operations-response', title: 'Detection and incident response',
    summary: 'Test rules on mixed traffic, investigate alerts, preserve access and report the outcome.',
    lessons: incidentLessons.map(({ slug, title, objectives, topic, minutes }) => ({
      id: incidentLessonId(slug), title, outcome: objectives.join('. ') + '.', topic, estimatedMinutes: minutes,
      theory: '', lab: 'soc-' + slug,
    })),
  },
];
