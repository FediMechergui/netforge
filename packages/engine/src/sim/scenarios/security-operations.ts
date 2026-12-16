import type { EndpointFixture } from '../../contracts/security.js';
import type { LabAssertion, ScenarioInfo } from '../../contracts/scenario.js';
import { SEC } from '../../contracts/time.js';
import { configText, device, link, ROUTER, topology, section } from './kit.js';
import { pcRouterPc } from './templates.js';
import { socEvidence } from './soc-evidence.js';
import { socCorrelate, socLogQuery } from './soc-log-investigations.js';
import { incidentLabs } from './soc-incidents.js';

type EndpointOs = EndpointFixture['os'];

const endpointPath = (os: EndpointOs, value: string): string => os === 'windows' ? `C:${value.toLowerCase()}` : value;

function operationsFixture(os: EndpointOs): EndpointFixture {
  const path = (value: string) => endpointPath(os, value);
  const directory = (value: string) => ({ path: path(value), kind: 'directory' as const, owner: 'analyst', group: 'analysts', mode: 0o755, classification: 0, content: '', acl: [], quarantined: false });
  const executable = (value: string, content: string) => ({ path: path(value), kind: 'file' as const, owner: 'analyst', group: 'analysts', mode: 0o755, classification: 0, content, acl: [], quarantined: false });
  const contentFile = (value: string, content: string) => ({ path: path(value), kind: 'file' as const, owner: 'analyst', group: 'analysts', mode: 0o600, classification: 0, content, acl: [], quarantined: false });
  const bin = os === 'windows' ? '/NetForge/bin' : '/usr/local/bin';
  const directories = os === 'windows'
    ? ['/', '/Users', '/Users/analyst', '/NetForge', bin, '/NetForge/logs']
    : ['/', '/home', '/home/analyst', '/usr', '/usr/local', bin, '/var', '/var/log'];
  const users: EndpointFixture['users'] = [
    { id: 'analyst', name: 'Security analyst', groups: ['analysts'], roles: ['analyst'], clearance: 2, administrator: true, disabled: false, attributes: { department: 'security', location: 'lab' } },
  ];
  const base = os === 'windows' ? '/Users/analyst' : '/home/analyst';
  const loader = `${bin}/fixture-loader`;
  const child = `${bin}/fixture-beacon`;
  const portal = `${bin}/portal-service`;
  const policy: EndpointFixture['policy'] = {
    accessModels: ['dac'], roleRules: [], attributeRules: [],
    applicationAllowlist: { enabled: false, paths: [] },
    firewall: { enabled: false, defaultIn: 'deny', defaultOut: 'allow', rules: [] },
    protection: { enabled: false, quarantineOnExecute: true },
  };
  return {
    format: 'netforge.endpoint/1', os, hostname: os === 'windows' ? 'soc-win-01' : 'soc-linux-01', groups: ['analysts'], users,
    files: [
      ...directories.map(directory),
      contentFile(`${base}/case.txt`, 'A bounded fixture scheduled the loader once. The loader has no approved service owner. A child beacon process is inert simulator state; no network action is configured.'),
      executable(portal, 'Approved simulated portal service.'),
      executable(loader, 'Authored fixture process used for analyst training.'),
      executable(child, 'Authored fixture child process used for analyst training.'),
      contentFile(os === 'windows' ? '/NetForge/logs/Security.evtx' : '/var/log/auth.log', 'Simulator events are available through the endpoint activity viewer.'),
    ],
    policy,
    services: [{ id: 'web', executable: path(portal), user: 'analyst', arguments: [], enabled: true, listen: { protocol: 'tcp', port: 8080 } }],
    jobs: [{ id: 'fixture-beacon-task', user: 'analyst', executable: path(loader), arguments: ['--fixture', 'scheduled'], at: SEC, interval: 60 * SEC, runs: 1, enabled: true }],
  };
}

const endpointExpression = (source: string): LabAssertion => ({ kind: 'expression', source });

function processInvestigation(os: EndpointOs, seed: number): ScenarioInfo {
  const windows = os === 'windows';
  const bin = windows ? '/NetForge/bin' : '/usr/local/bin';
  const loader = `${bin}/fixture-loader`;
  const child = `${bin}/fixture-beacon`;
  const taskList = windows ? 'tasklist' : 'ps';
  const eventLog = windows ? 'Get-WinEvent' : 'journalctl';
  const stopProcess = (pid: string) => windows ? `taskkill /PID ${pid}` : `kill ${pid}`;
  const moduleTitle = windows ? 'Windows process and event investigation' : 'Linux process and journal investigation';
  const noLoader = "endpoint('HOST').processes.some(p => p.executable.includes('fixture-loader') && p.state === 'killed')";
  const noChild = "endpoint('HOST').processes.some(p => p.executable.includes('fixture-beacon') && p.parent !== null && p.state === 'killed')";
  const jobRun = "endpoint('HOST').events.find(event => event.action === 'job.run' && event.target === 'fixture-beacon-task')";
  const parentStart = `endpoint('HOST').events.find(event => event.action === 'process.start' && event.reason.includes(${JSON.stringify('Started ' + endpointPath(os, loader))}))`;
  const childStart = `endpoint('HOST').events.find(event => event.action === 'process.start' && event.reason.includes(${JSON.stringify('Started ' + endpointPath(os, child))}))`;
  const parentProcess = `endpoint('HOST').processes.find(p => p.executable === ${JSON.stringify(endpointPath(os, loader))})`;
  const parentStop = `endpoint('HOST').events.find(event => event.action === 'process.stop' && event.target === String(${parentProcess}.pid))`;
  return {
    name: windows ? 'soc-windows-events' : 'soc-linux-processes',
    title: windows ? 'Reconstruct and contain a Windows fixture process tree' : 'Investigate and contain a Linux fixture process tree',
    description: windows
      ? 'Use simulated Windows event and process views to identify a scheduled fixture, inspect its child process and contain the tree without interrupting the portal service.'
      : 'Use simulated Linux journal and process views to identify a scheduled fixture, inspect its child process and contain the tree without interrupting the portal service.',
    category: 'security-lab', labType: 'build', course: 'Security operations',
    topic: windows ? 'Windows event triage' : 'Linux process triage',
    version: 1, difficulty: 2, estimatedMinutes: 24, seed,
    tags: ['security-operations', windows ? 'windows' : 'linux', 'endpoint-events', 'process-tree', 'manual-response'],
    objectives: ['Correlate fixture events and contain a process tree.'],
    instructions: [
      '## Situation', '',
      'HOST contains a healthy simulated portal and a scheduled, one-shot fixture loader. The loader and its child are authored training processes. They do not contain executable malware and have no network driver.',
      '', '## Investigate', '',
      `1. Open HOST's Endpoint desktop as \`analyst\`. Read the case file and inspect processes with \`${taskList}\`.`,
      `2. Review recent events with \`${eventLog}\`. Match the scheduled-job record to the loader process and note its PID.`,
      `3. Create the child fixture with \`spawn <loader-pid> ${endpointPath(os, child)} --fixture\`, then inspect its parent PID.`,
      '4. Remove the scheduled entry with `schedule remove fixture-beacon-task`, then stop the loader PID. Stopping its parent should end its child too.',
      '5. Inspect the events again. Preserve the event records and verify the portal process and TCP/8080 listener remain available.',
      '', '## Assessment', '',
      'The grader checks the parent and child process states, removal of the scheduled task, ordered source events, and continued service health. Killing only the child, deleting the case file, or stopping the portal does not complete the investigation.',
    ].join('\n'),
    build: () => {
      const host = device(`d_${windows ? 'soc_windows' : 'soc_linux'}`, 'pc.nfpc', 'HOST', 0, 0);
      host.endpoint = operationsFixture(os);
      return topology(seed, [host], [], ['Correlate evidence and contain the fixture process tree.'], `${moduleTitle}: identify the scheduled loader, stop its child tree, and retain portal service.`, { profile: 'P3' });
    },
    tasks: [
      {
        id: 'contain-tree', title: 'Stop the unauthorized process tree', description: 'Stop the scheduled loader and its observed child while preserving the event record.', points: 35,
        hint: 'Use the parent PID shown by the process viewer; the simulator stops owned descendants with it.',
        assertions: [endpointExpression(`${noLoader} && ${noChild}`)],
      },
      {
        id: 'remove-persistence', title: 'Remove the scheduled persistence', description: 'Delete the one-shot scheduled entry so it cannot run again after a restart.', points: 25,
        hint: 'Use `schedule list` to identify the exact fixture job ID, then remove that ID.',
        assertions: [endpointExpression("!endpoint('HOST').fixture.jobs.some(job => job.id === 'fixture-beacon-task')")],
      },
      {
        id: 'correlate-events', title: 'Preserve and correlate the event sequence', description: 'Show that the job ran, the loader and child started, and parent containment followed the child start.', points: 20,
        hint: 'The endpoint activity view records sequence numbers and process start/stop events.',
        assertions: [endpointExpression(`${parentStart} !== undefined && ${jobRun} !== undefined && ${childStart} !== undefined && ${parentStop} !== undefined && ${parentStart}.sequence < ${jobRun}.sequence && ${jobRun}.sequence < ${childStart}.sequence && ${childStart}.sequence < ${parentStop}.sequence`)],
      },
      {
        id: 'preserve-service', title: 'Keep the portal available', description: 'Retain the approved portal process and its simulated listener after containment.', points: 20,
        hint: 'Check the Services and netstat views after stopping the loader tree.',
        assertions: [endpointExpression("endpoint('HOST').processes.some(p => p.service === 'web' && p.state === 'running') && endpoint('HOST').sockets.some(s => s.localPort === 8080 && s.state === 'listening')")],
      },
    ],
  };
}

export const SECURITY_OPERATIONS_LABS: readonly ScenarioInfo[] = [
  processInvestigation('linux', 42001),
  processInvestigation('windows', 42002),
  {
    name: 'soc-session-reconstruction',
    title: 'Reconstruct a captured HTTP conversation',
    description: 'Enable a controlled fixture page, capture its real simulated TCP exchange, and reconstruct the request and response while accounting for capture gaps.',
    category: 'security-lab', labType: 'build', course: 'Security operations',
    topic: 'Capture and session reconstruction', version: 1, difficulty: 2, estimatedMinutes: 25, seed: 42003,
    tags: ['security-operations', 'capture-analysis', 'tcp-reassembly', 'http', 'evidence-quality'],
    objectives: ['Reassemble a TCP conversation from captured frames and state what the capture cannot prove.'],
    instructions: [
      '## Situation', '',
      'PC1 is an analyst workstation. R1 routes the lab subnets but its HTTP service is disabled. The requested page is an authored fixture and contains no user data.',
      '', '## Prepare the service', '',
      '1. Open R1 and enter configuration mode.',
      '2. Enable the HTTP service with `ip http server`.',
      '3. Add the fixture page with `ip http page /incident CASE-417: approved test request; source 10.0.0.1`.',
      '', '## Capture and reconstruct', '',
      '4. From PC1, start a NetScope capture on GigabitEthernet0, then open the browser and request `http://10.0.0.254/incident`.',
      '5. Filter for `tcp`, find the conversation between PC1 and R1, and open Follow stream. Confirm the client request, server status, and fixture body from the reconstructed directions.',
      '6. Read the capture completeness note. Internal sequence gaps identify missing bytes between observed segments; no reported internal gap does not prove that capture began before the conversation or continued through its end. HTTPS payload is not readable as HTTP text.',
      '', '## Assessment', '',
      'The grader checks that R1 is configured and independently captures the actual simulated exchange at PC1. It requires the HTTP request and fixture response body to be reconstructed from TCP payload. The stream view also reports sequence gaps and the limits of a capture with no observed gap.',
    ].join('\n'),
    build: () => {
      const world = pcRouterPc();
      const router = world.devices.find((d) => d.id === 'r1')!;
      router.config = configText([
        ['hostname R1'],
        section('interface GigabitEthernet0/0', ['ip address 10.0.0.254 255.255.255.0', 'no shutdown']),
        section('interface GigabitEthernet0/1', ['ip address 10.0.1.254 255.255.255.0', 'no shutdown']),
      ]);
      return world;
    },
    tasks: [
      {
        id: 'enable-fixture-service', title: 'Enable the controlled HTTP fixture', description: 'Start the simulated HTTP listener on R1 and serve the authored incident page.', points: 25,
        hint: 'Configure `ip http server` and add the `/incident` page with the exact CASE-417 fixture body.',
        assertions: [
          { kind: 'config', device: 'R1', path: 'ip.http.server', exists: true },
          { kind: 'config', device: 'R1', path: 'ip.http.page', contains: 'CASE-417: approved test request' },
        ],
      },
      {
        id: 'reconstruct-session', title: 'Rebuild the request and response', description: 'Prove the request, response and authored body are present in one reassembled TCP conversation.', points: 55,
        hint: 'A packet list shows individual frames; Follow stream orders payload bytes by TCP sequence number and labels each endpoint.',
        assertions: [{
          kind: 'captureStream', at: { device: 'PC1', port: 'GigabitEthernet0' }, from: 'PC1', url: 'http://10.0.0.254/incident',
          requestContains: 'GET /incident HTTP/1.1', responseContains: 'CASE-417: approved test request; source 10.0.0.1',
          runMs: 30_000, minPayloadBytes: 80, maxRetransmissions: 8,
        }],
      },
      {
        id: 'interpret-capture-limits', title: 'Interpret capture completeness', description: 'Use sequence-gap and retransmission evidence without claiming the capture proves the entire conversation.', points: 20,
        hint: 'A gap is observable only when later payload has a higher sequence number. A capture window cannot prove that earlier or later frames do not exist.',
        assertions: [{
          kind: 'captureStream', at: { device: 'PC1', port: 'GigabitEthernet0' }, from: 'PC1', url: 'http://10.0.0.254/incident',
          requestContains: 'GET /incident HTTP/1.1', responseContains: 'HTTP/1.1 200', minPayloadBytes: 80, maxRetransmissions: 8,
        }],
      },
    ],
  },
  {
    name: 'soc-flow-baseline',
    title: 'Establish a directional flow baseline',
    description: 'Capture a controlled HTTP exchange and compare the payload-free directional flow summaries at the client interface.',
    category: 'security-lab', labType: 'build', course: 'Security operations',
    topic: 'Flow-based traffic baselines', version: 1, difficulty: 2, estimatedMinutes: 24, seed: 42004,
    tags: ['security-operations', 'flow-analysis', 'capture-statistics', 'tcp', 'evidence-quality'],
    objectives: [
      'Compare forward and reverse transport tuples using captured packet and byte counters.',
      'State that local capture summaries are not IPFIX exporter or collector records.',
    ],
    instructions: [
      '## Situation', '',
      'PC1 is an analyst workstation. R1 routes its subnet and serves an authored inventory-baseline page containing no user data.',
      '', '## Prepare the fixture', '',
      '1. On R1, enable `ip http server`.',
      '2. Add `/baseline` with `ip http page /baseline CASE-OPS-72: approved inventory heartbeat; workstation PC1`.',
      '', '## Capture and compare', '',
      '3. Start a NetScope capture on PC1 GigabitEthernet0 and request `http://10.0.0.254/baseline` from the PC1 browser.',
      '4. Open Statistics → Flows. Find the TCP row from PC1 to R1 port 80 and its reverse row from R1 port 80 to PC1. Compare packet counts, captured frame bytes, and first/last simulated time.',
      '5. The summary contains addresses, protocol, ports, counters, and times; it does not retain payload. This capture-derived view is local to NetScope. It is not an IPFIX exporter, sampling policy, or collector.',
      '', '## Assessment', '',
      'The grader independently captures the real simulated HTTP exchange at PC1. It requires a paired forward/reverse TCP flow with enough packets and frame bytes to establish that the fixture responded. Failed requests, a one-sided capture, and capture overflow do not pass.',
    ].join('\n'),
    build: () => {
      const world = pcRouterPc();
      const router = world.devices.find((d) => d.id === 'r1')!;
      router.config = configText([
        ['hostname R1'],
        section('interface GigabitEthernet0/0', ['ip address 10.0.0.254 255.255.255.0', 'no shutdown']),
        section('interface GigabitEthernet0/1', ['ip address 10.0.1.254 255.255.255.0', 'no shutdown']),
      ]);
      return world;
    },
    tasks: [
      {
        id: 'enable-fixture-service', title: 'Prepare the inventory baseline page', description: 'Enable R1 HTTP and add the authored response used for repeatable flow observation.', points: 25,
        hint: 'Use `ip http server` and add the exact `/baseline` response fixture.',
        assertions: [
          { kind: 'config', device: 'R1', path: 'ip.http.server', exists: true },
          { kind: 'config', device: 'R1', path: 'ip.http.page', contains: 'CASE-OPS-72: approved inventory heartbeat' },
        ],
      },
      {
        id: 'compare-directions', title: 'Compare both directions of the exchange', description: 'Prove that a real captured HTTP request produced forward and reverse TCP flow summaries.', points: 75,
        hint: 'The client and server directions have reversed address and port fields. Capture at PC1 GigabitEthernet0 and compare both rows.',
        assertions: [{
          kind: 'captureFlow', at: { device: 'PC1', port: 'GigabitEthernet0' }, from: 'PC1', url: 'http://10.0.0.254/baseline',
          runMs: 30_000, minPackets: 4, minBytes: 240, maxDirectionalFlows: 8,
        }],
      },
    ],
  },
  {
    name: 'soc-ipfix-template',
    title: 'Read an IPFIX template and data record',
    description: 'Build IPFIX v10 template/data messages from a bounded simulated capture and decode them with an offline collector.',
    category: 'security-lab', labType: 'build', course: 'Security operations',
    topic: 'IPFIX templates and collection', version: 1, difficulty: 2, estimatedMinutes: 28, seed: 42005,
    tags: ['security-operations', 'ipfix', 'flow-export', 'collector', 'template-lifecycle', 'evidence-quality'],
    objectives: [
      'Identify the ordered IANA information elements in an IPFIX template and matching data record.',
      'Decode both directions of a simulated HTTP exchange and distinguish IP octets from link-layer frame bytes.',
    ],
    instructions: [
      '## Situation', '',
      'R1 serves an authorized inventory-baseline page. You will capture the simulated exchange, make IPFIX v10 messages from the retained directional flows, and deliver the messages to an in-browser collector.',
      '', '## Prepare the fixture', '',
      '1. On R1, enable `ip http server` and add the `/baseline` response shown in the task hint.',
      '2. Start a NetScope capture on PC1 GigabitEthernet0 and request `http://10.0.0.254/baseline` from the PC1 browser.',
      '', '## Encode and inspect', '',
      '3. Open Statistics → Flows → Open IPFIX template / collector lab. Keep observation domain ID `42007` and encode the retained rows.',
      '4. Verify Template ID 256 arrives in a Template Set before its Data Set. Read the address, protocol, port, packet-count and IP-octet elements in their announced order.',
      '5. Confirm the collector decoded the forward request and reverse response records. IP octet counters include IP headers and payload; the local frame-byte totals include link headers and are a different measure.',
      '6. Inspect the sequence number and raw message prefix. A template-only message does not advance the record sequence; the Data Set follows the learned template.',
      '', '## Assessment', '',
      'The grader independently captures the real HTTP exchange, encodes an IPFIX v10 template and data record using the same ordered field profile, and sends them to a bounded collector. It checks the observation domain, template-before-data order, both TCP directions, packet and IP-octet counters, and retained records.',
      '', '> Fidelity limit: this is an offline IPFIX format and collector exercise over captured flow summaries. It does not configure a router exporter, sampling, UDP transport, or remote collector.',
    ].join('\n'),
    build: () => {
      const world = pcRouterPc();
      const router = world.devices.find((d) => d.id === 'r1')!;
      router.config = configText([
        ['hostname R1'],
        section('interface GigabitEthernet0/0', ['ip address 10.0.0.254 255.255.255.0', 'no shutdown']),
        section('interface GigabitEthernet0/1', ['ip address 10.0.1.254 255.255.255.0', 'no shutdown']),
      ]);
      return world;
    },
    tasks: [
      {
        id: 'prepare-service', title: 'Prepare the inventory baseline page', description: 'Enable R1 HTTP and publish the authored fixture response.', points: 25,
        hint: 'Configure `ip http server` and add `ip http page /baseline CASE-OPS-72: approved inventory heartbeat; workstation PC1`.',
        assertions: [
          { kind: 'config', device: 'R1', path: 'ip.http.server', exists: true },
          { kind: 'config', device: 'R1', path: 'ip.http.page', contains: 'CASE-OPS-72: approved inventory heartbeat' },
        ],
      },
      {
        id: 'inspect-template', title: 'Encode and inspect the IPFIX records', description: 'Collect template 256 and decode both directions of the simulated TCP exchange.', points: 75,
        hint: 'Run the HTTP fixture, capture PC1 GigabitEthernet0, then encode the selected flow rows in Statistics → Flows using domain 42007.',
        assertions: [{
          kind: 'captureIpfix', at: { device: 'PC1', port: 'GigabitEthernet0' }, from: 'PC1', url: 'http://10.0.0.254/baseline',
          responseContains: 'CASE-OPS-72: approved inventory heartbeat',
          observationDomainId: 42007, runMs: 30_000, minRecords: 2, maxRecords: 32,
        }],
      },
    ],
  },
  {
    name: 'soc-router-export',
    solution: {
      R2: ['ip http server', 'ip http page /incident CASE-OPS-73: approved inventory heartbeat; workstation PC1', 'ipfix collector'],
      R1: [
        'flow exporter LAB-EXPORTER destination 10.0.12.2 port 4739 observation-domain 42008',
        'flow monitor LAB-MONITOR exporter LAB-EXPORTER sample-one-in 2 idle-timeout 1',
        'interface GigabitEthernet0/0', 'ip flow monitor LAB-MONITOR input', 'exit',
        'interface GigabitEthernet0/1', 'ip flow monitor LAB-MONITOR input',
      ],
    },
    title: 'Export sampled router flows to a collector',
    description: 'Configure ingress flow sampling on R1, export real IPFIX v10 messages over simulated UDP, and verify decoded bidirectional records at the remote R2 collector.',
    category: 'security-lab', labType: 'build', course: 'Security operations',
    topic: 'Router flow export and sampling', version: 1, difficulty: 3, estimatedMinutes: 32, seed: 42006,
    tags: ['security-operations', 'ipfix', 'router-export', 'sampling', 'udp', 'remote-collector', 'evidence-quality'],
    objectives: [
      'Prepare a controlled web fixture on R2 and configure R2 as a bounded dual-stack IPFIX collector.',
      'Configure R1 exporter destination/domain, deterministic 1-in-2 sampling, and ingress monitors on both request and response interfaces.',
      'Verify that a real authorized HTTP exchange produces sampled IPFIX template/data messages over simulated UDP and decoded records in both directions.',
    ],
    instructions: [
      '## Situation', '',
      'PC1 sends an authorized web request through R1 to the controlled HTTP fixture on R2. R1 must observe ingress traffic on both sides of the route, export sampled flow metadata over simulated UDP, and deliver it to R2. The export contains addresses, protocol, ports and counters; it never includes the HTTP body.',
      '', '## Prepare the remote fixture', '',
      '1. On R2, enable `ip http server` and add `/incident` with `CASE-OPS-73: approved inventory heartbeat; workstation PC1`.',
      '2. Configure `ipfix collector` on R2. The default collector port is UDP/4739; `show ipfix collector` reports its listener and decoded state.',
      '', '## Configure the router exporter', '',
      '3. On R1, add `flow exporter LAB-EXPORTER destination 10.0.12.2 port 4739 observation-domain 42008`.',
      '4. Add `flow monitor LAB-MONITOR exporter LAB-EXPORTER sample-one-in 2 idle-timeout 1`.',
      '5. Under both R1 GigabitEthernet0/0 and GigabitEthernet0/1, attach `ip flow monitor LAB-MONITOR input`. One interface sees the request; the other sees the response.',
      '', '## Verify delivery', '',
      '6. From PC1, request `http://10.0.12.2/incident` in the browser, then inspect `show ipfix exporter` on R1 and `show ipfix collector` on R2.',
      '7. Confirm R1 exported records without send/cache errors. On R2, check observation domain 42008, sampled IPv4/TCP template 260 and its `samplingInterval` element, decoded forward/reverse records, sequence gaps, malformed messages and retention drops.',
      '', '## Assessment', '',
      'The grader independently captures and verifies the successful HTTP response, waits through the idle timeout, and reads the R1/R2 process state after actual simulated UDP delivery. It requires the matching exporter, monitor and input attachment, both TCP directions, the learned sampled template, the configured sampling interval and zero malformed or retention-dropped records. A configured send without remote receipt does not pass.',
    ].join('\n'),
    build: () => {
      const world = pcRouterPc();
      world.devices.splice(world.devices.findIndex((candidate) => candidate.id === 'pc2'), 1);
      world.links = world.links.filter((candidate) => candidate.id !== 'l_r1_pc2');
      const router = world.devices.find((candidate) => candidate.id === 'r1')!;
      router.config = configText([
        ['hostname R1'],
        section('interface GigabitEthernet0/0', ['ip address 10.0.0.254 255.255.255.0', 'no shutdown']),
        section('interface GigabitEthernet0/1', ['ip address 10.0.12.1 255.255.255.0', 'no shutdown']),
      ]);
      world.devices.push(device('r2', ROUTER, 'R2', 520, 150, configText([
        ['hostname R2'],
        section('interface GigabitEthernet0/0', ['ip address 10.0.12.2 255.255.255.0', 'no shutdown']),
        ['ip route 10.0.0.0 255.255.255.0 10.0.12.1'],
      ])));
      world.links.push(link('l_r1_r2', 'r1', 'GigabitEthernet0/1', 'r2', 'GigabitEthernet0/0'));
      world.objectives = ['Export sampled flows to the remote collector.'];
      world.notes = 'PC1 reaches the authored HTTP fixture on R2 through R1. R1 monitors ingress on both routed interfaces and sends sampled IPFIX v10 messages to R2 over the directly connected 10.0.12.0/24 link.';
      return world;
    },
    tasks: [
      {
        id: 'prepare-service', title: 'Prepare the remote fixture and collector', description: 'Serve the bounded HTTP fixture and start the collector on R2.', points: 20,
        hint: 'Configure R2 with `ip http server`, the exact `/incident` body, and `ipfix collector`.',
        assertions: [
          { kind: 'config', device: 'R2', path: 'ip.http.server', exists: true },
          { kind: 'config', device: 'R2', path: 'ip.http.page', contains: 'CASE-OPS-73: approved inventory heartbeat' },
          { kind: 'process', device: 'R2', process: 'ipfix', path: 'collectorPort', equals: 4739 },
        ],
      },
      {
        id: 'configure-exporter', title: 'Configure sampled ingress export', description: 'Define the R2 destination/domain, set 1-in-2 sampling and attach the monitor to both sides of R1.', points: 35,
        hint: 'Use exporter `LAB-EXPORTER`, monitor `LAB-MONITOR`, observation domain 42008 and idle timeout 1 second. Attach input monitoring on both R1 routed interfaces.',
        assertions: [
          { kind: 'process', device: 'R1', process: 'ipfix', path: 'exporters.0.destination', equals: '10.0.12.2' },
          { kind: 'process', device: 'R1', process: 'ipfix', path: 'exporters.0.observationDomainId', equals: 42008 },
          { kind: 'process', device: 'R1', process: 'ipfix', path: 'monitors.0.sampleOneIn', equals: 2 },
          { kind: 'process', device: 'R1', process: 'ipfix', path: 'interfaceMonitors.0.monitor', equals: 'LAB-MONITOR' },
          { kind: 'process', device: 'R1', process: 'ipfix', path: 'interfaceMonitors.1.monitor', equals: 'LAB-MONITOR' },
        ],
      },
      {
        id: 'verify-transport', title: 'Verify real remote IPFIX collection', description: 'Collect the authorized HTTP exchange and decode the sampled record set at R2 over UDP.', points: 45,
        hint: 'Request the fixture from PC1 and inspect `show ipfix exporter` on R1 plus `show ipfix collector` on R2.',
        assertions: [{
          kind: 'captureIpfixTransport', at: { device: 'PC1', port: 'GigabitEthernet0' }, from: 'PC1',
          url: 'http://10.0.12.2/incident', responseContains: 'CASE-OPS-73: approved inventory heartbeat',
          exporterDevice: 'R1', exporterName: 'LAB-EXPORTER', collectorDevice: 'R2', collectorAddress: '10.0.12.2',
          collectorPort: 4739, observationDomainId: 42008, sampleInterval: 2, runMs: 30_000, minRecords: 2,
        }],
      },
    ],
  },
  socEvidence,
  socLogQuery,
  socCorrelate,
  ...incidentLabs,
];
