import type { IncidentLesson } from '../../curriculum/security-operations/incident-lessons.js';
import type { Observation } from '../../security/log-search.js';
import { login, stamp } from './soc-log-investigations.js';

const web = (id: string, time: string, client: string, account: string, request: string, route: string, status: number, verdict: string): Observation =>
  ({ ...stamp(id, time), source: 'web', client, account, request, route, status, verdict });
const flow = (id: string, time: string, exporterHost: string, destination: string, bytes: number): Observation =>
  ({ ...stamp(id, time), source: 'flow', exporterHost, destination, port: 443, bytes, protection: 'tls' });
const dns = (id: string, time: string, client: string, guid: string, question: string, answer: string): Observation =>
  ({ ...stamp(id, time), source: 'dns', client, guid, question, answer });
const process = (id: string, time: string, computer: string, user: string, logon: string, guid: string, image: string): Observation =>
  ({ ...stamp(id, time), source: 'process', computer, user, logon, guid, image });
const arp = (id: string, time: string, client: string, address: string, mac: string): Observation =>
  ({ ...stamp(id, time), source: 'arp', client, address, mac });
const dhcp = (id: string, time: string, client: string, server: string, gateway: string, lease: string): Observation =>
  ({ ...stamp(id, time), source: 'dhcp', client, server, gateway, lease });

export interface ShiftCase {
  key: string;
  seed: number;
  records: Observation[];
  brief: string;
  first: string;
  initial: [code: string, ...ids: string[]];
  second: string;
  final: [code: string, ...ids: string[]];
  state: 'resolved' | 'escalated';
  confidence: 'medium' | 'high';
  note: string;
  terms: string[];
  detector?: string;
  response?: { job: string; executable: string; recover: boolean };
}

export const shiftCases: Record<IncidentLesson['slug'], ShiftCase> = {
  signature: {
    key: 'WEB-8', seed: 42012,
    records: [
      web('W1', '09:40:00', 'desk-1', 'lin', 'req-81', '/library', 200, 'allowed'),
      web('W2', '09:40:03', 'desk-2', 'sal', 'req-82', '/library', 403, 'input-blocked'),
      web('W3', '09:40:04', 'desk-2', 'sal', 'req-83', '/calendar', 403, 'input-blocked'),
      web('W4', '09:40:06', 'desk-3', 'tom', 'req-84', '/library', 403, 'role-denied'),
      web('W5', '09:40:07', 'desk-4', 'ada', 'req-85', '/library', 403, 'input-blocked'),
      web('W6', '09:40:08', 'desk-1', 'lin', 'req-86', '/library', 200, 'allowed'),
    ],
    brief: 'The library owner needs an alert for each input validation block on /library. Retain ordinary visits, role denials and events for other routes as controls. Use the minimum signature with source, name and result. Compare a broad rule with the final rule on all six records.',
    detector: 'signature source=web name=/library result=input-blocked',
    first: 'Run a Signature rule and use its selected evidence. Classify the shared control decision as input-blocked or role-denied.',
    initial: ['input-blocked', 'W2', 'W5'],
    second: 'Keep the two alerts. Decide whether the observed requests were blocked-only or access-confirmed. The ticket asks about the control outcome alone. Close a verified block as resolved.',
    final: ['blocked-only', 'W2', 'W5'], state: 'resolved', confidence: 'high',
    note: 'Name the two affected request identifiers and the route.', terms: ['req-82', 'req-85', '/library'],
  },
  'anomaly-window': {
    key: 'COUNT-5', seed: 42013,
    records: [
      login('I1', '10:20:00', 'lab-1', 'nora', 'a1', 'denied'),
      login('I2', '10:20:00', 'hall-2', 'sam', 'b1', 'denied'),
      login('I3', '10:20:05', 'hall-2', 'sam', 'b2', 'denied'),
      login('I4', '10:20:06', 'lab-2', 'nora', 'a2', 'denied', '10:21:10'),
      login('I5', '10:20:07', 'lab-2', 'nora', 'a3', 'allowed'),
      login('I6', '10:20:10', 'lab-3', 'nora', 'a4', 'denied'),
      login('I7', '10:20:11', 'hall-2', 'sam', 'b3', 'denied'),
      login('I8', '10:21:00', 'lab-1', 'nora', 'a5', 'denied'),
    ],
    brief: 'The lab workload contains a burst of three denials across workstations. The hall workload represents normal retries by a second account. Test one rolling rule using source and result on both workloads. Choose the widest whole-second window that alerts once on the burst and never on the hall control. Count by account, with both boundaries included.',
    detector: 'window account 3 10 source=identity result=denied',
    first: 'Select Rolling window. Try a wide window, narrow it and keep the qualifying evidence including the trigger. Record the affected account as the finding code.',
    initial: ['nora', 'I1', 'I4', 'I6'],
    second: 'Keep only the triggering row as evidence for the final decision. Escalate the observed pattern as retry-burst or compromise-confirmed. Use medium confidence when the cause still needs verification.',
    final: ['retry-burst', 'I6'], state: 'escalated', confidence: 'medium',
    note: 'Include the affected account, the control account and your window in seconds using the format 5s.', terms: ['nora', 'sam', '10s'],
  },
  'lan-investigation': {
    key: 'LAN-17', seed: 42014,
    records: [
      dhcp('L1', '11:10:00', 'art-1', '10.4.0.2', '10.4.0.1', '10.4.0.32'),
      arp('A2', '11:10:01', 'art-1', '10.4.0.1', '02:00:00:00:04:01'),
      dhcp('L3', '11:10:02', 'art-3', '10.4.0.9', '10.4.0.8', '10.4.0.53'),
      arp('A4', '11:10:03', 'art-1', '10.4.0.4', '02:00:00:00:04:04'),
      arp('A5', '11:10:05', 'art-1', '10.4.0.1', '02:00:00:00:04:08'),
      dhcp('L6', '11:10:08', 'art-2', '10.4.0.2', '10.4.0.1', '10.4.0.33'),
    ],
    brief: 'The art room has one authorized DHCP server at 10.4.0.2. Its gateway is 10.4.0.1 at 02:00:00:00:04:01. The change register lists no failover. A printer owns 10.4.0.4. For DHCP rows peer is the issuing server. For ARP rows it is the claimed IP.',
    first: 'Select only the unauthorized lease. Choose rogue-dhcp or arp-conflict for the first finding.',
    initial: ['rogue-dhcp', 'L3'],
    second: 'Add the two observations that show the gateway mapping at one client before and after the change. Escalate the second finding as arp-conflict or lease-change. Rate the observed conflict itself.',
    final: ['arp-conflict', 'A2', 'L3', 'A5'], state: 'escalated', confidence: 'high',
    note: 'Name both affected clients and the gateway proposed by the unauthorized server.', terms: ['art-1', 'art-3', '10.4.0.8'],
  },
  'dns-investigation': {
    key: 'DNS-22', seed: 42015,
    records: [
      dns('D1', '12:00:00', 'pod-4', 'browser', 'fees.school.test', '192.0.2.20'),
      dns('D2', '12:00:01', 'pod-4', 'updater', 'health.school.test', '192.0.2.15'),
      dns('D3', '12:00:02', 'pod-4', 'p-72', 'a7.queue.test', '198.51.100.23'),
      dns('D4', '12:00:11', 'pod-4', 'updater', 'health.school.test', '192.0.2.15'),
      dns('D5', '12:00:12', 'pod-4', 'p-72', 'b8.queue.test', '198.51.100.23'),
      dns('D6', '12:00:14', 'pod-4', 'browser', 'fees.school.test', '203.0.113.95'),
      dns('D7', '12:00:21', 'pod-4', 'updater', 'health.school.test', '192.0.2.15'),
      dns('D8', '12:00:22', 'pod-4', 'p-72', 'c9.queue.test', '198.51.100.23'),
    ],
    brief: 'The only approved fees.school.test answer is 192.0.2.20. There is no migration. The updater queries health.school.test every ten seconds. Investigate a possible poisoned answer and a separate pattern of periodic queries with changing labels.',
    first: 'Select both observations of the fees service. Choose answer-drift or expected-rotation.',
    initial: ['answer-drift', 'D1', 'D6'],
    second: 'Add the three unexplained periodic lookups and exclude the authorized health check. Escalate as possible-beacon or tunnel-proven. Rate the hypothesis of a communication channel.',
    final: ['possible-beacon', 'D1', 'D3', 'D5', 'D6', 'D8'], state: 'escalated', confidence: 'medium',
    note: 'Include the unexpected fees address, process ID and interval in seconds (for example 5s). Explain why changing names cannot establish a tunnel.', terms: ['203.0.113.95', 'p-72', '10s'],
  },
  'web-investigation': {
    key: 'AUTH-6', seed: 42016,
    records: [
      web('H1', '13:15:01', 'tablet-2', 'mai', 'r-60', '/search', 200, 'allowed'),
      web('H2', '13:15:02', 'tablet-3', 'guest', 'r-61', '/search', 403, 'injection-blocked'),
      web('H3', '13:15:09', 'tablet-2', 'mai', 'r-62', '/login', 401, 'denied'),
      web('H4', '13:15:10', 'tablet-2', 'qa', 'r-63', '/login', 401, 'denied'),
      web('H5', '13:15:15', 'tablet-2', 'mai', 'r-64', '/login', 401, 'denied'),
      web('H6', '13:15:20', 'tablet-2', 'mai', 'r-65', '/login', 200, 'allowed'),
      web('H7', '13:15:21', 'tablet-1', 'lee', 'r-66', '/login', 200, 'allowed'),
    ],
    brief: 'The portal recorded an input control decision and a separate pattern of repeated authentication failures before a success. The qa user was running a documented negative test. Only redacted transaction records are available.',
    first: 'Select the blocked injection indicator alone. Enter its request value as the finding code.',
    initial: ['r-61', 'H2'],
    second: 'Keep the blocked request and add the three login requests for the account needing follow-up. Escalate using that account as the finding code. Rate the direct observation of which account had the sequence, leaving its cause open.',
    final: ['mai', 'H2', 'H3', 'H5', 'H6'], state: 'escalated', confidence: 'high',
    note: 'Identify the account on the blocked request, the later successful login request ID and the client that logged in.', terms: ['guest', 'r-65', 'tablet-2'],
  },
  'encrypted-exfiltration': {
    key: 'TLS-14', seed: 42017,
    records: [
      flow('F1', '19:59:55', 'vault', '192.0.2.80', 8300000),
      dns('N2', '20:00:00', 'studio-5', 'p-31', 'store.example.test', '203.0.113.40'),
      flow('F3', '20:00:03', 'studio-5', '203.0.113.40', 2400000),
      flow('F4', '20:00:05', 'studio-6', '203.0.113.40', 3200),
      flow('F5', '20:00:11', 'studio-5', '203.0.113.40', 1600000),
      flow('F6', '20:00:12', 'studio-5', '192.0.2.15', 800),
    ],
    brief: 'At 20:00 UTC an unsampled sensor reported large outbound protected transfers. The vault backup to 192.0.2.80 is approved. Studio workstations normally send fewer than 10,000 bytes per minute. Identify the anomalous sender and quantify its transfers to a single new destination.',
    first: 'Select only the matching outbound flows for the anomalous sender. Use the sender hostname as the finding code.',
    initial: ['studio-5', 'F3', 'F5'],
    second: 'Add the preceding resolver answer. Escalate as suspected-transfer or files-confirmed. Rate the inference that sensitive data left the school.',
    final: ['suspected-transfer', 'N2', 'F3', 'F5'], state: 'escalated', confidence: 'medium',
    note: 'Give the destination, combined outbound bytes as digits without commas, and protection protocol. Explain what is still hidden.', terms: ['203.0.113.40', '4000000', 'tls'],
  },
  'attack-map': {
    key: 'MAP-9', seed: 42018,
    records: [
      process('P1', '14:01:00', 'media-7', 'svc', 's-8', 'p-12', 'registered-task:queue-sync'),
      process('P2', '14:01:00', 'media-7', 'svc', 's-8', 'p-15', 'calendar'),
      dns('Q3', '14:01:10', 'media-7', 'p-12', 'pulse.example.test', '198.51.100.51'),
      dns('Q4', '14:01:11', 'media-7', 'p-15', 'calendar.school.test', '192.0.2.11'),
      dns('Q5', '14:01:20', 'media-7', 'p-12', 'pulse.example.test', '198.51.100.51'),
      dns('Q6', '14:01:30', 'media-7', 'p-12', 'pulse.example.test', '198.51.100.51'),
    ],
    brief: 'The endpoint sensor labels a verified scheduler registration with registered-task and a task name. It preserves the process identifier for subsequent resolver requests. Use the technique references from the lesson. No operator identity is recorded.',
    first: 'Select the registration record. Enter the ATT&CK technique family for the scheduled task, including the capital T.',
    initial: ['T1053', 'P1'],
    second: 'Add resolver records directly linked to that process. Escalate with the ATT&CK DNS sub-technique ID as a hypothesis for the later communication stage. Rate the inference.',
    final: ['T1071.004', 'P1', 'Q3', 'Q5', 'Q6'], state: 'escalated', confidence: 'medium',
    note: 'Map the victim hostname, capability (task name), infrastructure (IP), adversary (name or unknown), and suspected later kill-chain stage (installation or C2).',
    terms: ['media-7', 'queue-sync', '198.51.100.51', 'unknown', 'c2'],
  },
  containment: {
    key: 'OPS-12', seed: 42019,
    records: [
      process('P1', '15:00:01', 'review', 'analyst', 's-9', 'p-25', '/bin/portal'),
      process('P2', '15:00:02', 'review', 'analyst', 's-9', 'p-91', '/bin/old-sync'),
      dns('D3', '15:00:03', 'review', 'p-91', 'retired.example.test', '203.0.113.64'),
      dns('D4', '15:00:04', 'review', 'p-25', 'fees.school.test', '192.0.2.20'),
    ],
    brief: 'A retired sync task still launches on REVIEW. The portal on TCP 8080 must stay online throughout. The analyst is authorized to isolate only the retired executable and retire its schedule. Use Processes, Activity and schedule list in Terminal to confirm which file the job starts.',
    first: 'Select the retired process and its lookup. Enter the process identifier from the log as the finding code.',
    initial: ['p-91', 'P2', 'D3'],
    response: { job: 'retired-sync', executable: 'old-sync', recover: false },
    second: 'In Terminal use quarantine PATH and schedule remove JOB. Verify the portal process and listener. Keep the reviewed records and close the case with contained or service-lost according to the verified outcome.',
    final: ['contained', 'P2', 'D3'], state: 'resolved', confidence: 'high',
    note: 'Name the isolated file, removed job and port that remained available.', terms: ['old-sync', 'retired-sync', '8080'],
  },
  capstone: {
    key: 'IR-27', seed: 42020,
    records: [
      login('I1', '18:12:00', 'review', 'analyst', 's-72', 'allowed'),
      login('I2', '18:12:01', 'review', 'analyst', 's-71', 'allowed'),
      process('P3', '18:12:02', 'review', 'analyst', 's-71', 'p-5', '/bin/portal'),
      process('P4', '18:12:03', 'review', 'analyst', 's-72', 'p-9', '/bin/draft-copy'),
      dns('D5', '18:12:04', 'review', 'p-5', 'fees.school.test', '192.0.2.20'),
      dns('D6', '18:12:05', 'review', 'p-9', 'staging.example.test', '198.51.100.98'),
      flow('F7', '18:12:06', 'review', '192.0.2.20', 4500),
      flow('F8', '18:12:07', 'review', '198.51.100.98', 630000),
    ],
    brief: 'Accept the exercise scope on REVIEW. The evening shift has an unapproved scheduled job, an offline archive service and a healthy portal. Only portal and archive are authorized. Preserve portal TCP 8080 throughout. Restore archive TCP 8443 after isolation. The portal uses fees.school.test. Preserve all original files.',
    first: 'Reconstruct the four-record chain for the unapproved job from sign-in through outbound flow. Enter the linked session value as the finding code.',
    initial: ['s-72', 'I1', 'P4', 'D6', 'F8'],
    response: { job: 'draft-export', executable: 'draft-copy', recover: true },
    second: 'Quarantine the unapproved executable, remove its scheduled job and restore the archive service. Confirm both listeners. Keep the four records. Close the local recovery ticket as restored or unresolved based on verified availability. Document the remaining data question separately.',
    final: ['restored', 'I1', 'P4', 'D6', 'F8'], state: 'resolved', confidence: 'high',
    note: 'Include the job, destination address, both service ports and whether payload contents are known or unknown.',
    terms: ['draft-export', '198.51.100.98', '8080', '8443', 'unknown'],
  },
};
