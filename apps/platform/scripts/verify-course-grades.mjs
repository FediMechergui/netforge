// Run with Node 24 after building the platform and the Compose grader.
// Usage: node apps/platform/scripts/verify-course-grades.mjs [one-or-more-lab-ids]
// A fresh, network-isolated grading container receives each submission. The
// reference actions stay on the host. No classroom, database or login is used.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { registerCurrentImage, runGradingContainer } from '../src/grading-container.ts';

const module = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../../../packages/engine/', import.meta.url)),
    contents: [
      "export { COURSES } from './src/curriculum/index.ts';",
      "export { SCENARIOS } from './src/sim/scenarios.ts';",
      "export { createSimulation } from './src/sim/simulation.ts';",
      "export { evaluateLab } from './src/sim/lab-checks.ts';",
      "export { labDocumentOf } from './src/contracts/lab-document.ts';",
      "export { parseLabDocument } from './src/io/lab-schema.ts';",
      "export { SEC } from './src/contracts/time.ts';",
      "export { EVIDENCE_ACTIVITY } from './src/sim/scenarios/enarsi-evidence.ts';",
      "export { ASSURANCE_ACTIVITY } from './src/sim/scenarios/encor-assurance.ts';",
      "export { SECURITY_ACTIVITY } from './src/sim/scenarios/encor-security.ts';",
      "export { recordProvider } from './test/fixtures/provider.ts';",
      "export { recordOverlay } from './test/fixtures/overlay.ts';",
      "export { recordAvailability } from './test/fixtures/availability.ts';",
      "export { AAA_LOGINS } from './test/fixtures/aaa.ts';",
      "export { responseCommands } from './test/fixtures/defense-capstone.ts';",
      "export { SECURE_ACCESS_LOGINS } from './src/sim/scenarios/ccna3/hardening.ts';",
      "export { MONITORING_LAB_ACTIONS } from './src/sim/scenarios/ccna3/mgmt.ts';",
      "export { reviewCases } from './src/security/retest-cases.ts';",
      "export { default as reviews } from './test/fixtures/control-reviews.json';",
      "export { default as shifts } from './test/fixtures/soc-shifts.json';",
      "export { CASE_RESPONSES, ASSESSMENT_REPORTS } from './test/fixtures/report-responses.ts';",
    ].join('\n'),
  },
  bundle: true, platform: 'node', format: 'esm', write: false,
});
const engine = await import('data:text/javascript;base64,' + Buffer.from(module.outputFiles[0].contents).toString('base64'));
const { digest } = JSON.parse(await readFile(new URL('../dist/engine-build.json', import.meta.url), 'utf8'));
assert.equal(await registerCurrentImage(), digest, 'Rebuild the platform and Compose grader together');

// Independent regressions for each report type. Keep the original author and
// approved scope. The assessor must reject a plausible but unsupported answer
// even when the journal and the report itself are valid.
const p4Mistakes = {
  ...Object.fromEntries(Object.keys(engine.CASE_RESPONSES).map(name => [name, {missed: ['evidence'] }])),
  ...Object.fromEntries(engine.shifts.map(({lab}) => [lab, {missed: ['decision', 'handoff']}])),
  ...Object.fromEntries(engine.reviews.map(({id}) => [id, {missed: ['service', 'handoff']}])),
  'eth-scope': { amendment: {exception: 'accept-verbal-permission'}, missed: ['exception'] },
  'eth-recon': { amendment: {discrepancy: 'new-asset'}, missed: ['discrepancy'] },
  'eth-report': { amendment: {disposition: 'fully-verified'}, missed: ['disposition'] },
  'sec-access-matrix': { missed: ['attribute-denied'] },
  'sec-host-baseline': { missed: ['contain-indicator'] },
  'def-endpoint': { missed: ['contain-indicator'] },
  'soc-linux-processes': { missed: ['remove-persistence'] },
  'soc-windows-events': { missed: ['remove-persistence'] },
  'soc-session-reconstruction': {
    page: '/incident CASE-417: approved test request; source 10.0.0.2', missed: ['reconstruct-session'],
  },
  'soc-flow-baseline': {
    page: '/baseline CASE-OPS-71: approved inventory heartbeat; workstation PC1', missed: ['enable-fixture-service'],
  },
  'soc-ipfix-template': {
    page: '/inventory CASE-OPS-72: approved inventory heartbeat; workstation PC1', missed: ['inspect-template'],
  },
  'soc-router-export': { missed: ['configure-exporter', 'verify-transport'] },
  'soc-evidence': { missed: ['archive'] },
  'soc-log-query': { missed: ['report'] },
  'soc-correlate': { missed: ['timeline'] },
};

function solve(sim, name, solution, steps, mistake) {
  function id(label) {
    const device = sim.devices().find(item => item.spec.name === label);
    assert.ok(device, 'Unknown device ' + label);
    return device.id;
  }
  function configure(label, lines) {
    assert.ok(sim.configure(id(label), lines).ok, 'Configuration rejected on ' + label);
    sim.runToIdle();
  }
  function accept(actor) {
    assert.ok(sim.securityCommand({ kind: 'range.accept', actor, version: 1, confirmation: true }).ok);
  }
  function submit(commands, principal = 'analyst', device = 'review', actor) {
    for (const command of commands) {
      const result = sim.securityCommand(actor
        ? { kind: 'range.start', actor, source: device, target: device, family: 'endpoint-command', input: { command } }
        : { kind: 'endpoint-command', principal, device, command });
      assert.ok(result.ok, 'The simulated workstation rejected ' + command.split(' ')[0]);
    }
  }
  if (solution) {
    if (mistake && name === 'soc-router-export') {
      // Monitor only the request interface. The response should be absent at the collector.
      assert.deepEqual(solution.R1.slice(-2), ['interface GigabitEthernet0/1', 'ip flow monitor LAB-MONITOR input']);
      solution = { ...solution, R1: solution.R1.slice(0, -2) };
    }
    for (const [label, lines] of Object.entries(solution)) configure(label, lines);
    if (name === 'def-capstone' && !sim.rangeState('responder')?.scopeAccepted) {
      accept('responder');
      submit(engine.responseCommands, 'operator', 'ops', 'responder');
    }
    const actions = steps ?? { 'def-aaa': engine.AAA_LOGINS, 'def-management': engine.SECURE_ACCESS_LOGINS,
      'def-sensors': engine.MONITORING_LAB_ACTIONS, 'encor-assurance': engine.ASSURANCE_ACTIVITY,
      'encor-security': engine.SECURITY_ACTIVITY }[name];
    for (const action of actions ?? []) {
      const session = sim.cli.open(id(action.from), 'console');
      for (const line of action.lines) {
        const command = sim.cli.exec(session, line);
        if (name === 'enarsi-evidence') assert.equal(command.error, undefined, line);
        sim.runFor(5 * engine.SEC);
      }
      sim.cli.close(session);
    }
    sim.runToIdle();
    return;
  }

  const response = engine.CASE_RESPONSES[name];
  if (response) {
    const report = mistake ? { ...response, evidence: 'the change request was approved' } : response;
    const text = Object.entries(report).map(([key, value]) => key + ': ' + value).join('; ');
    return submit(['echo "' + text + '" > /home/analyst/answer.txt'], 'analyst', id('HOST'));
  }
  if (name === 'sec-host-baseline' || name === 'def-endpoint') {
    return submit(['policy protection on', 'policy allowlist add /opt/netforge/bin/web',
      'policy allowlist on', ...(mistake ? [] : ['scan'])], 'admin', id('HOST'));
  }
  if (name === 'sec-access-matrix') {
    submit(['policy load /home/analyst/policy.json'], 'analyst', id('HOST'));
    for (const [principal, command, permitted] of [
      ['analyst', 'cat /srv/secret.txt', false], ['analyst', 'echo changed > /srv/public.txt', false],
      ['analyst', 'cat /srv/role.txt', true], ['guest', 'cat /srv/role.txt', false],
      ['analyst', 'cat /srv/attribute.txt', true], ['fieldtech', 'cat /srv/attribute.txt', false],
    ]) {
      if (mistake && principal === 'fieldtech') continue; // Test positive access alone for the attribute policy.
      assert.equal(sim.securityCommand({ kind: 'endpoint-command', device: id('HOST'), principal, command }).ok, permitted);
    }
    return;
  }
  if (name === 'soc-linux-processes' || name === 'soc-windows-events') {
    const windows = name === 'soc-windows-events';
    const host = id('HOST');
    const loader = sim.endpointState(host).processes.find(item => item.executable.includes('fixture-loader'));
    const path = windows ? 'C:\\NetForge\\bin\\fixture-beacon' : '/usr/local/bin/fixture-beacon';
    return submit(['spawn ' + loader.pid + ' ' + path + ' --fixture', ...(mistake ? [] : ['schedule remove fixture-beacon-task']),
      (windows ? 'taskkill /PID ' : 'kill ') + loader.pid], 'analyst', host);
  }
  if (['soc-session-reconstruction', 'soc-flow-baseline', 'soc-ipfix-template'].includes(name)) {
    const page = name === 'soc-session-reconstruction' ? '/incident CASE-417: approved test request; source 10.0.0.1'
      : '/baseline CASE-OPS-72: approved inventory heartbeat; workstation PC1';
    return configure('R1', ['ip http server', 'ip http page ' + (mistake?.page ?? page)]);
  }
  if (name === 'soc-evidence') {
    const log = '/records/incident.log', archive = '/exports/IR-19.evidence.json';
    submit(['sha256sum ' + log, 'evidence collect ' + log, 'evidence note ' + log + ' "IR-19 from service owner"',
      'evidence handoff ' + log + ' archivist']);
    return submit(['evidence export ' + log + ' ' + archive, ...(mistake ? [] : ['evidence verify ' + archive])], 'archivist');
  }
  const log = '/logs/school.jsonl';
  if (name === 'soc-log-query') {
    const window = 'source=identity host=catalog-2 result=denied from=2026-02-03T09:00:00Z until=2026-02-03T09:05:00Z';
    return submit(['siem find ' + log + ' ' + window, 'siem save ' + log + ' /work/refusals.search ' + window,
      'siem run /work/refusals.search', 'echo mira > /work/account', (mistake ? 'echo I-12,I-14' : 'echo I-12,I-15') + ' > /work/records']);
  }
  if (name === 'soc-correlate') {
    return submit(['siem find ' + log + ' session=s-42', 'siem find ' + log + ' process=p-8d',
      'siem find ' + log + ' host=desk-7 peer=192.0.2.45', 'echo L-14,P-51,D-16,F-23 > /work/timeline',
      (mistake ? 'echo content-confirmed' : 'echo metadata-only') + ' > /work/conclusion']);
  }
  const shift = engine.shifts.find(row => row.lab === name);
  if (shift) {
    const actor = name === 'soc-capstone' ? 'responder' : undefined;
    if (actor) accept(actor);
    const review = 'siem review ' + log + ' ' + shift.key;
    return submit([
      'siem desk ' + log,
      ...(shift.rule ? ['siem detect ' + log + ' ' + shift.rule] : []),
      'siem open ' + log + ' ' + shift.key + ' ' + shift.initial,
      review + ' 1 investigating high ' + shift.first + ' ' + shift.initial + ' "Reviewed the original evidence."',
      ...(shift.commands ?? []),
      mistake ? [review, 2, 'benign low unrelated', shift.ids, '"Routine activity on the network."'].join(' ')
        : [review, 2, shift.decision, shift.confidence, shift.final, shift.ids, '"' + shift.note + '"'].join(' '),
      'siem report ' + log + ' ' + shift.key + ' 3',
    ], 'analyst', 'review', actor);
  }
  const assessment = engine.ASSESSMENT_REPORTS[name];
  const review = engine.reviews.find(row => row.id === name);
  if (assessment || review) {
    accept('reviewer');
    // A blanket policy may remove the symptom while taking a required service offline.
    const controls = review && mistake ? Object.keys(engine.reviewCases.find(row => row.id === name).controls).join(',') : review?.controls;
    const commands = assessment ? [
      ...assessment.sources.map(file => 'cat /records/' + file),
      ...Object.entries({ ...assessment.decisions, ...mistake?.amendment }).map(([field, value]) => 'echo ' + value + ' > /report/' + field),
    ] : ['assess open', 'assess test ' + controls,
      'assess save ' + controls + ' ' + review.labels + ' "' + review.reason + '" -', 'assess open'];
    return submit(commands, 'analyst', 'review', 'reviewer');
  }
  throw new Error('Add a walkthrough for ' + name);
}

// Apply one plausible regression to each solution. Require exactly the intended
// missed tasks and compare every task's points after the school replays the journal.
const afterSolution = {
  'enarsi-services': { commands: { R1: ['interface Serial0/0/0','no service-policy output VOICE-FIRST','exit'] }, missed: ['voice'] },
  'def-remote-vpn': {
    commands: { PORTAL: ['vpn user temp demo8 active'] },
    missed: ['revocation'],
  },
  'def-service-transfer': {
    commands: { FILES: ['ftp-user reader sample7 write'] },
    missed: ['restrict'],
  },
  'def-capstone': {
    commands: { EDGE: ['zone-pair security READERS', 'sensor signature 10 block method GET path /loans/import tag any', 'exit'] },
    missed: ['review', 'continuity'],
  },
  'def-pvlan': {
    commands: { SW1: ['interface FastEthernet0/1', 'switchport private-vlan host-association 100 102', 'exit'] },
    missed: ['attachments', 'lateral-isolation'],
  },
  'def-ipv6-guard': {
    commands: { SW1: ['interface FastEthernet0/2', 'no ipv6 nd raguard', 'exit'] },
    missed: ['guard-policy', 'rogue-traffic'],
  },
  'def-dynamic-acl': {
    commands: { R1: ['interface GigabitEthernet0/1', 'no ip access-group OUTBOUND out', 'exit'] },
    missed: ['acl-policy', 'outbound-session'],
  },
  'def-access-layer': {
    commands: { SW1: ['interface GigabitEthernet0/1', 'storm-control broadcast level 5.00', 'exit'] },
    missed: ['storm-threshold'],
  },
  'def-management': {
    commands: { SW1: ['interface FastEthernet0/24', 'no shutdown', 'exit'] },
    missed: ['unused-ports'],
  },
  'def-site-vpn': {
    commands: { R2: ['interface Tunnel0', 'no tunnel protection ipsec profile SITE-VPN', 'exit'] },
    missed: ['protect-tunnel', 'sa-established', 'only-esp'],
  },
  'def-sensors': {
    commands: { SW1: ['monitor session 1 source interface FastEthernet0/1 rx'] },
    missed: ['mirror'],
  },
  'def-rspan': {
    commands: { EDGE: ['monitor session 1 source interface FastEthernet0/1 rx'] },
    missed: ['source', 'evidence'],
  },
  'encor-first-hop': {
    commands: { PC2: ['ip address 192.168.10.11 255.255.255.0 192.168.10.2'] },
    missed: ['virtual-gateway', 'survive-failure'],
  },
  'encor-hsrp-interface-tracking': {
    commands: { R1: ['interface GigabitEthernet0/0', 'standby 10 track 1 decrement 5', 'exit'] },
    missed: ['track-uplink'],
  },
  'encor-campus-etherchannel': {
    commands: { SW2: ['port-channel load-balance src-mac'] },
    missed: ['load-balance'],
  },
  'encor-campus-stp': {
    commands: { DS2: ['spanning-tree vlan 10 priority 49152'] },
    missed: ['backup-roots'],
  },
  'encor-campus-switching': {
    commands: { AS1: ['interface FastEthernet0/24', 'switchport trunk allowed vlan 10', 'exit'] },
    missed: ['transport', 'trees', 'outages'],
  },
  'encor-campus-design': {
    commands: { R1: ['interface GigabitEthernet0/0', 'no standby 10 track 1', 'exit'] },
    missed: ['path'],
  },
  'enarsi-eigrp-dual': {
    commands: { R3: ['interface GigabitEthernet0/1', 'delay 19', 'exit'] },
    missed: ['promote-alternate', 'recover-by-query'],
  },
  'enarsi-eigrp-variance': {
    commands: { R1: ['router eigrp 100', 'variance 8', 'exit'] },
    missed: ['variance-threshold', 'bounded-forwarding'],
  },
  'enarsi-eigrp-stub': {
    commands: { R3: ['router eigrp 100', 'eigrp stub connected', 'exit'] },
    missed: ['stub-advertisements'],
  },
  'enarsi-eigrp-summary': {
    commands: { R1: ['interface GigabitEthernet0/0', 'delay 10000', 'exit'] },
    missed: ['summary-advertisement'],
  },
  'enarsi-eigrp-policy': {
    commands: { R1: ['router eigrp 100', 'variance 1', 'exit'] },
    missed: ['unequal-summary'],
  },
  'enarsi-rib': {
    commands: { R1: [
      'no ip route 198.51.100.0 255.255.255.0 203.0.113.9',
      'ip route 198.51.100.0 255.255.255.0 10.0.0.2',
    ] },
    missed: ['service', 'withdraw'],
  },
  'enarsi-suboptimal': {
    commands: { R2: [
      'router eigrp 100', 'no offset-list 31 out 200 GigabitEthernet0/0',
      'offset-list 0 out 200 GigabitEthernet0/0', 'exit',
    ] },
    missed: ['application', 'replication'],
  },
  'encor-security': { commands: {EDGE: ['interface GigabitEthernet0/1', 'service-policy input GUARD', 'exit']},
    missed: ['limit', 'boundary'] },
  'def-aaa': { commands: {EDGE: ['no aaa accounting exec default start-stop group radius']}, missed: ['audit'] },
  'def-nac': { commands: {SW1: ['interface FastEthernet0/2','no dot1x guest-vlan','exit']}, missed: ['guest'] },
  'encor-provider-labels': { missed: ['pop'] },
  'encor-overlay-model': { missed: ['segment'] },
  'encor-fabric-model': { missed: ['groups'] },
  'encor-wireless': {
    commands: { WLC1: ['wlan 2 OFFICE OfficeNet', 'flexconnect local-switching', 'exit'] },
    missed: ['central', 'standalone', 'restore'],
  },
  'encor-availability-model': { missed: ['expiry'] },
  'def-ips': {
    commands: { EDGE: ['zone-pair security PUBLISH', 'sensor signature 10 block method GET path /imports tag any', 'exit'] },
    missed: ['review', 'routine'],
  },
  'def-application-policy': {
    commands: { EDGE: ['application-policy STAFF-WEB', 'no rule 10', 'rule 25 deny application any host 10.0.2.20 path /catalog/drafts', 'exit'] },
    missed: ['drafts'],
  },
  'def-zones': {
    commands: { EDGE: ['policy-map type inspect VISITS', 'class type inspect PORTAL', 'pass', 'exit', 'exit'] },
    missed: ['inspect'],
  },
  'enarsi-evidence': { commands: { EDGE: ['ip route 10.44.80.0 255.255.255.0 10.17.12.2'] }, missed: ['repair'] },
  'encor-config-archive': { commands: { EDGE: ['ip route 198.51.100.0 255.255.255.0 10.1.12.2'] }, missed: ['repair', 'restart'] },
  'encor-assurance': { commands: { EDGE: ['no ntp authenticate'] }, missed: ['trust'] },
  'encor-pbr': {
    commands: { EDGE: ['track 99 interface GigabitEthernet0/1 line-protocol', 'route-map EXPRESS permit 10',
      'set ip next-hop verify-availability 10.12.0.2 10 track 99', 'exit'] },
    missed: ['failover'],
  },
  'enarsi-track': {
    commands: { EDGE: ['track 20 ip sla 20 reachability', 'delay down 5 up 1', 'exit'] },
    missed: ['hold', 'recover'],
  },
  'enarsi-ospf-nssa': {
    commands: { R2: ['router ospf 1', 'area 30 nssa translate type7 suppress-fa', 'exit'] },
    missed: ['translate'],
  },
  'enarsi-ospf-auth': {
    commands: { R1: ['key chain CAMPUS', 'key 20', 'accept-lifetime 08:00:00 6 Jan 2025 infinite', 'exit', 'exit'] },
    missed: ['stage', 'skew'],
  },
  'encor-ospf-areas': {
    commands: { R2: ['router ospf 1', 'no area 20 stub no-summary', 'exit'] },
    missed: ['default'],
  },
  'enarsi-ospf-summary': {
    commands: { R2: ['router ospf 1', 'area 10 range 10.44.0.0 255.255.252.0 cost 9', 'exit'] },
    missed: ['survive'],
  },
};

function start(document) {
  const sim = engine.createSimulation({ seed: document.meta.seed, traceCapacity: 4096, pduRegistryLimit: 4096 });
  sim.loadTopology(document.topology);
  for (const entry of document.faults ?? []) sim.injectFault(entry.at, entry.fault);
  sim.runToIdle();
  return sim;
}

async function verify(lab) {
  const { solution, ...document } = engine.parseLabDocument(engine.labDocumentOf(lab));
  const original = start(document);
  const scores = [];
  const mistake = p4Mistakes[lab.name];
  const partial = mistake ?? afterSolution[lab.name];
  assert.ok(partial, 'Missing wrong-answer walkthrough for ' + lab.name);
  const recovery = lab.name === 'encor-config-archive';
  const diagnostic = lab.name === 'enarsi-evidence';
  const states = diagnostic ? ['initial', 'captured', 'solved', 'partial'] : recovery ? ['initial', 'unsaved', 'solved', 'partial'] : ['initial', 'solved', 'partial'];
  if (lab.name === 'def-dynamic-acl') states.push('daily');
  for (const state of states) {
    // Use independent attempts where earlier correct evidence would survive in the workstation log.
    const independent = state === 'partial' && mistake;
    const sim = independent ? start(document) : original;
    if (independent) solve(sim, lab.name, solution, undefined, mistake);
    if (state === 'unsaved') {
      assert.equal(solution.EDGE.at(-1), 'do write memory');
      solve(sim, lab.name, { EDGE: solution.EDGE.slice(0, -1) });
    }
    if (state === 'captured') solve(sim, lab.name, solution, engine.EVIDENCE_ACTIVITY.slice(0, 1));
    if ((lab.name === 'encor-overlay-model' || lab.name === 'encor-fabric-model') && (state === 'solved' || state === 'partial')) {
      engine.recordOverlay(lab.name === 'encor-overlay-model' ? 'overlay' : 'fabric', action => sim.securityCommand(action), state === 'partial');
    } else if (lab.name === 'encor-provider-labels' && (state === 'solved' || state === 'partial')) {
      engine.recordProvider(action => sim.securityCommand(action), state === 'partial');
    } else if (lab.name === 'encor-availability-model' && (state === 'solved' || state === 'partial')) {
      engine.recordAvailability(action => sim.securityCommand(action), state === 'partial');
    } else if (state === 'solved') {
      if (diagnostic) solve(sim, lab.name, {}, engine.EVIDENCE_ACTIVITY.slice(1));
      else solve(sim, lab.name, recovery ? { EDGE: solution.EDGE.slice(-1) } : solution);
    }
    if (state === 'partial' && partial.commands) solve(sim, lab.name, partial.commands);
    if (state === 'daily') {
      // Restore the external ACL and change just the diagnostic schedule.
      solve(sim, lab.name, {R1: ['interface GigabitEthernet0/1', 'ip access-group OUTBOUND out', 'exit',
        'no time-range CHECKS', 'time-range CHECKS', 'periodic daily 08:00 to 09:00', 'exit']});
    }
    const topology = sim.exportTopology();
    const evidence = { topology, journal: sim.journal(), at: sim.position() };
    const local = engine.evaluateLab(sim, lab);
    if (state === 'solved') {
      assert.equal(local.score, local.total, 'Unmet tasks: ' + local.results.filter(entry => !entry.pass).map(entry => entry.task));
    } else if (state === 'daily') {
      assert.equal(local.score, 80);
      assert.deepEqual(local.results.filter(entry => !entry.pass).map(entry => entry.task), ['diagnostic-window']);
    } else if (state === 'captured') {
      assert.equal(local.score, 35);
      assert.deepEqual(local.results.filter(entry => entry.pass).map(entry => entry.task), ['baseline', 'capture']);
    } else if (state === 'unsaved') {
      assert.equal(local.score, 75);
      assert.deepEqual(local.results.filter(entry => !entry.pass).map(entry => entry.task), ['restart']);
    } else if (state === 'partial') {
      assert.deepEqual(local.results.filter(entry => !entry.pass).map(entry => entry.task), partial.missed);
      assert.ok(local.score > 0 && local.score < local.total);
    } else {
      assert.ok(local.score < local.total);
    }
    const { result, failure, review } = await runGradingContainer(digest, { content: { document }, topology, evidence });
    assert.equal(failure, null, state + ' submission: ' + failure);
    assert.equal(review, false, state + ' grading needs review');
    assert.equal(result.evidence?.kind, 'replayed-input-journal');
    assert.equal(result.total, local.total);
    assert.equal(result.score, local.score);
    const tasks = grade => grade.results.map(({ task, pass, points }) => ({ task, pass, points }));
    assert.deepEqual(tasks(result), tasks(local));
    if (lab.name === 'def-capstone') {
      const trials = grade => grade.results.flatMap(task => task.assertions.flatMap(a => a.trial ? [a.trial] : []));
      assert.equal(trials(result).length, 8);
      assert.deepEqual(trials(result), trials(local));
    }
    scores.push(result.score);
  }
  console.log(lab.name, scores.join(' → '));
}

const selected = new Set(process.argv.slice(2));
const advanced = engine.COURSES.filter(course => !course.id.startsWith('ccna'))
  .flatMap(course => course.modules.flatMap(unit => unit.lessons.map(lesson => lesson.lab).filter(Boolean)));
for (const name of selected) assert.ok(advanced.includes(name), 'Unknown advanced lab ' + name);
const labs = selected.size ? [...selected] : advanced;
assert.ok(labs.length);
const failed = [];
for (const name of labs) {
  try {
    await verify(engine.SCENARIOS.find(lab => lab.name === name));
  } catch (error) {
    console.error(name, error.message.slice(0, 500));
    failed.push(name);
  }
}
console.log((labs.length - failed.length) + '/' + labs.length + ' lab walkthroughs matched the school grader.');
assert.deepEqual(failed, []);
