/** Lesson material shared with the scenario catalog. Evidence and rubrics stay in the simulator. */
export const incidentLessons = [
  {
    slug: 'signature', title: 'Test a passive web signature', topic: 'Detection rules', minutes: 24,
    objectives: ['Match a specific class of web events without flagging its controls', 'Separate blocked requests from successful access', 'Hand off a tested signature finding'],
    theory: [
      '## Start with a decision',
      'Suppose a portal blocks a request and logs a policy verdict. A rule that matches the portal name alone also flags successful visits. A rule that checks only the status code catches unrelated denials. Combine the source, route and verdict that distinguish the event you intend to review.',
      '## Test a rule on controls',
      'In the incident desk a signature is a conjunction of exact, case-sensitive field matches. For example, `source=web name=/books result=denied` selects only the denied visits to that route. A missing field fails the match. The desk rejects rules pinned to record IDs, individual requests or absolute times.',
      'Keep some ordinary traffic and a similar event on a different route in the same test. Identify each extra alert and each missed target before changing the rule. A useful regression test changes only one field at a time.',
      '## State the effect',
      'The detector replays records passively. Its alert cannot block traffic. If a web control reports a denial, attribute that decision to the control. Include the original requests and the limits of what their status codes show in your report.',
    ],
  },
  {
    slug: 'anomaly-window', title: 'Tune an alert against two workloads', topic: 'Rolling thresholds', minutes: 28,
    objectives: ['Distinguish a burst from a slower control using one rule', 'Identify the triggering event and its supporting records', 'Document who was counted and the time boundary'],
    theory: [
      '## Define the population',
      'A busy lab can generate several failed logins from different students in one second. Counting by workstation answers a different question from counting by account. Choose a key that stays the same across the activity you want to measure.',
      '## Walk the window forward',
      'The desk sorts by event time and then record ID. For each match it keeps the same group’s earlier matches back to and including the left boundary. At 20 seconds a 10-second window includes the event at 10 seconds. It excludes an event at 9 seconds even if the collector received it later.',
      'A trigger is the event that reaches or exceeds the count. The supporting set includes the earlier qualifying events. The next matching event can also trigger while the count remains high. Duplicate evidence is selected once.',
      '## Compare workloads',
      'Use one rule on both the labeled burst and a normal workload. Check whether widening the window catches legitimate retries. Record the tradeoff and avoid inferring account compromise from refusals alone.',
    ],
  },
  {
    slug: 'lan-investigation', title: 'Trace two conflicting gateway reports', topic: 'ARP and DHCP evidence', minutes: 28,
    objectives: ['Identify the lease issued outside the approved server list', 'Distinguish a conflicting address mapping from a changed lease', 'Report both clients and the exceptional gateway'],
    theory: [
      '## Separate configuration from forwarding',
      'A DHCP acknowledgement records the server, the lease and the proposed gateway. An ARP observation links a local IP address to a link-layer address at one client. A client can have the correct gateway IP and still learn an unexpected hardware address for it.',
      '## Compare against the right baseline',
      'Check the approved server list, gateway and active gateway hardware address for this segment and time. In the normalized timeline, peer is the server for DHCP and the claimed address for ARP. A replacement router or planned failover can produce a legitimate change.',
      '## Preserve the distinction',
      'For a lease problem, retain the acknowledgement and the relevant client. For a mapping conflict, retain the two claims for the same address on the same client. An unrelated printer announcement is a useful control. Escalate the conflicting observations without assigning an intent or an operator from a hardware address.',
    ],
  },
  {
    slug: 'dns-investigation', title: 'Separate resolver drift from periodic lookups', topic: 'DNS investigations', minutes: 32,
    objectives: ['Locate an answer inconsistent with the approved service address', 'Evaluate periodic changing names against a documented exception', 'Report the questionable process and limits of DNS evidence'],
    theory: [
      '## Check the answer first',
      'A resolver may return different addresses for the same name because of geography, service balancing or a migration. Before raising a poisoning concern, compare the answer with an approved address list for that network and change window. Preserve both sides of an unexplained change.',
      '## Compare cadence and labels',
      'Measure intervals using event time. A repeated interval can indicate a beacon or a normal health check. Changing labels beneath one suffix can warrant investigation for a possible tunnel. The shape of a name alone cannot establish what data moved.',
      '## Test an alternative',
      'Group by host and process. Match a known updater to its documented name, schedule and owner. Then isolate unexplained periodic requests and request process or resolver evidence. Report the difference between an observed mismatch and a hypothesis about its cause.',
    ],
  },
  {
    slug: 'web-investigation', title: 'Scope a portal incident by request and account', topic: 'Web control records', minutes: 27,
    objectives: ['Identify the request stopped by input validation', 'Link repeated authentication refusals to the later success', 'Distinguish exposed accounts from unrelated visitors'],
    theory: [
      '## Use transaction identifiers',
      'A reverse proxy can serve many users through one address. Keep the request ID, account, route, response status and recorded control decision together. The simulated logs omit request bodies and passwords. The request ID is the reference for a server-side follow-up.',
      '## Separate outcomes',
      'An input filter can reject an injection indicator before application processing. The denial is evidence that this control acted. It does not establish a changed database. An authentication refusal and a later success on a different route require their own timeline.',
      '## Bound the scope',
      'Check the same account and client across the interval. Set aside the known test account. A valid login after several refusals can be an ordinary retry. Escalate the pattern for verification with the account owner and identify the specific requests to review.',
    ],
  },
  {
    slug: 'encrypted-exfiltration', title: 'Assess an unusual encrypted transfer', topic: 'Encrypted flow analysis', minutes: 30,
    objectives: ['Separate the approved backup from an unusual destination', 'Correlate timing and outbound volume with a resolver answer', 'Qualify a suspected transfer without claiming payload visibility'],
    theory: [
      '## Establish direction and coverage',
      'These records measure outbound bytes at the named exporting host. Compare like intervals, destinations and directions. In a sampled feed, check the sampling policy before interpreting a total. In this exercise the records are unsampled.',
      '## Use independent indicators',
      'A large transfer can be the nightly backup. Compare its time and address with the approved job. For an unexplained peer, look for a preceding DNS answer at the same host, then total only the matching outbound records. A time correlation still leaves other applications as possible sources.',
      '## Respect the visibility boundary',
      'The protection field describes observed transport metadata. Port 443 alone would be insufficient. A protected connection can reveal timing and volume while hiding file names and contents. Request authorized endpoint audit records to test the data-loss hypothesis.',
    ],
  },
  {
    slug: 'attack-map', title: 'Map evidence without inventing an actor', topic: 'ATT&CK, Diamond Model and kill chain', minutes: 33,
    objectives: ['Map a recorded scheduled task to a technique family', 'Map DNS activity with an appropriate degree of confidence', 'Connect the victim, capability and infrastructure while preserving uncertainty'],
    theory: [
      '## Choose the narrowest defensible mapping',
      'A task registration can support [Scheduled Task/Job T1053](https://attack.mitre.org/techniques/T1053/). It does not identify who configured it. A service merely running at login is weaker evidence for that specific technique.',
      '## Separate technique and stage',
      'A kill chain describes stages in an incident. Task registration can support persistence during installation. Subsequent repeated lookups can motivate a command-and-control hypothesis. [DNS T1071.004](https://attack.mitre.org/techniques/T1071/004/) describes communication using DNS. An ordinary lookup alone does not demonstrate such a channel.',
      '## Draw the relationships',
      'For a Diamond Model event, name the victim, the capability and the infrastructure, and leave the adversary unknown when evidence is missing. Use a process identifier to link the observations. Mark a tentative stage and confidence explicitly so the next analyst can test an alternative explanation.',
    ],
  },
  {
    slug: 'containment', title: 'Contain a job while keeping the portal online', topic: 'Proportionate response', minutes: 30,
    objectives: ['Correlate an unapproved job with the active executable', 'Quarantine the original and remove its schedule while retaining portal access', 'Verify the listener and record the recovery decision'],
    theory: [
      '## Choose the smallest effective action',
      'Identify the unapproved job, executable and active process. Compare these with the required portal service and its listener before acting. Stopping a process can leave its launch mechanism in place. Stopping a whole host also disrupts unrelated clients.',
      '## Preserve and contain',
      'In the simulator, quarantine preserves the file and cancels its active process tree and pending executions. Remove the schedule separately to prevent later reuse. Deleting the original loses evidence and makes it harder to explain the change.',
      '## Verify continuity',
      'Confirm that the portal process still owns the listener and its access rule remains effective. Check that no instance of the isolated program is running. Record the original evidence, the change and the residual risk for the service owner.',
    ],
  },
  {
    slug: 'capstone', title: 'Lead the evening shift response', topic: 'Incident response capstone', minutes: 45,
    objectives: ['Triage a scoped incident from identity, process, resolver and flow records', 'Contain the job and recover the affected service without interrupting the portal', 'Deliver a reproducible incident report with residual uncertainty'],
    theory: [
      '## Set the boundary',
      'Read the school’s scope, service dependencies and available evidence. Name the service that must stay up, the failed service to restore and the endpoint you can change. Record the starting condition before choosing a response.',
      '## Test the timeline',
      'Follow the sign-in session into the process record, then join the process to DNS. Compare the returned address, host and time with the flow. Check for concurrent approved work. These joins differ in strength, so state which claim still requires corroboration.',
      '## Recover and hand off',
      'Isolate the affected executable and its launch mechanism. Restore the approved service, verify its listener and recheck the protected portal. Include a finding, the supporting observation IDs, the disposition and a follow-up question. Review [NIST incident response guidance](https://csrc.nist.gov/pubs/sp/800/61/r3/final) for the wider relationship between detection, response and recovery.',
    ],
  },
] as const;

export type IncidentLesson = typeof incidentLessons[number];
export const incidentLessonId = (slug: string) => 'security-operations-' + slug;
export const incidentTasks = ['triage', 'decision', 'handoff'] as const;
