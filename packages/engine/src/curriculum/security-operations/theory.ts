import type { LessonTheoryMap } from '../../contracts/curriculum.js';

const md = (...lines: string[]): string => lines.join('\n');

export const SECURITY_OPERATIONS_THEORY: LessonTheoryMap = {
  'security-operations-evidence': [
    '## Acquire the original', '',
    'Preserve the bytes the owner supplied, including line endings. Compare the calculated SHA-256 digest with a receipt obtained through an independent channel. Record the original path, account and collection time so a second reviewer can identify the exhibit.',
    '', '## Record who holds the evidence', '',
    'A custody record follows the exhibit from collection to handoff. Add the case reference, how the exhibit was obtained and the name of the receiving custodian. The recipient needs permission to read the source. The simulation enforces ownership of the custody record when a reviewer annotates, transfers or exports it.',
    '', '## Verify the export', '',
    'The JSON package contains the original UTF-8 text, byte count, SHA-256 digest, timed custody entries, exporting account and a digest of the manifest. Verification recomputes the hashes and checks the order of the handoffs. Compare the result with the independent receipt. A person who controls a whole package can recompute its hashes, so a school can also replay the recorded exercise to establish which account performed the actions.',
  ].join('\n'),
  'security-operations-ipfix-template': md(
    '## Templates give flow records their meaning', '',
    'IPFIX version 10 messages have a 16-byte header followed by Sets. A Template Set (Set ID 2) announces a Template ID and an ordered list of information-element IDs and field lengths. A Data Set uses that Template ID as its Set ID, so a collector can decode each fixed-width record without guessing field order. Templates belong to an observation domain and must be received before the corresponding Data Set.', '',
    'This lesson uses IANA information elements for source and destination IPv4/IPv6 addresses, protocol number, transport ports, packet delta count, and IP octet delta count. The octet counter counts IP headers and payload, not Ethernet headers. The local capture view still shows captured frame-byte totals; those values are not substituted for IP octets. This profile does not include flow timestamps or payload.', '',
    'The sequence number is the number of Data Records sent before the message. A Template-only message does not advance it. A gap can indicate missing export records; it is evidence of a discontinuity, not proof of which flow was lost. A collector also needs bounded template expiry and record retention so stale schemas and unbounded data do not accumulate.', '',
    '## Practise it', '',
    'In **Read an IPFIX template and data record**, capture the controlled `/baseline` HTTP exchange at PC1 and open **Statistics → Flows → Open IPFIX template / collector lab**. Encode the rows under observation domain 42007. Confirm that template 256 precedes its Data Set, identify the source/destination and counter elements, and inspect the decoded forward and reverse records. This is an offline browser protocol exercise: it does not configure a router exporter, sampling policy, UDP transport, or a network collector.',
  ),
  'security-operations-ipfix-export': md(
    '## Separate flow creation from flow export', '',
    'A router exporter needs four pieces to work together: a collector address and UDP port, a 32-bit observation-domain ID, a monitor that selects the exporter and sampling interval, and an ingress attachment on the interfaces whose traffic matters. This lesson uses deterministic 1-in-N packet sampling and a bounded active-flow cache. A flow is exported when its idle timer expires; a busy flow can therefore remain active until traffic pauses.', '',
    'IPFIX v10 sends a Template Set before data records that use the template. The template identifies each field by information-element number and length, including IPv4 endpoints, protocol, transport ports, packet count, IP octets, and sampling interval. The message sequence counts exported Data Records, not template-only messages. The observation domain scopes template IDs and sequence state at the collector.', '',
    'A UDP send request is not proof of collection. Check the exporter’s send errors, then inspect the remote collector’s learned template, decoded records, sequence gaps, malformed messages and retention drops. The collector does not receive application payload. Sampling and bounded retention can omit evidence, so counters describe what this configured telemetry path observed.', '',
    '## Practise it', '',
    'In **Export sampled router flows to a collector**, R1 observes ingress traffic on both the client and remote-router links, samples one packet in two, and exports expired records to R2 over simulated UDP/4739. Enable the controlled HTTP fixture on R2, configure the exporter and monitor on R1, and start the collector on R2. Compare `show ipfix exporter` with `show ipfix collector` after PC1 requests `/incident`; verify template 260, the sampling interval, the observation domain, and both TCP directions.',
  ),
  'security-operations-linux-processes': md(
    '## Read the process tree as evidence', '',
    'A process list is a point-in-time view. The parent PID links a child to the process that started it; it does not, by itself, prove the parent owner intended the child. Compare the executable path, account, start event, scheduled task, and the service that must remain healthy.', '',
    'The endpoint journal records simulator actions in sequence. A scheduled-job record followed by a loader start and a child start supports a bounded timeline. Keep the original records and distinguish a process that was attempted from one that actually started.', '',
    '## Contain the source and persistence', '',
    'Remove the recurring or scheduled source first, then stop the parent process. The simulator ends owned descendants with the parent and retains the stop events. Avoid deleting files during triage; deleting artifacts removes useful evidence and is not required to stop a running process.', '',
    '## Practise it', '',
    'In **Trace a Linux scheduled process tree**, compare `ps` with `journalctl`, create the inert child fixture, remove the named schedule, stop the loader, and verify the portal process and listener are still present. The exercise runs entirely inside the endpoint simulator.',
  ),
  'security-operations-windows-events': md(
    '## Correlate event records and process state', '',
    'Use the Windows process view to see the current parent and child IDs. Use the event viewer to order scheduled-task, process-start, and process-stop records. A timestamp or account name is evidence to investigate, not proof of intent or attribution.', '',
    'An event record can remain after its process exits. Confirm both the historical event and the current process state. Keep the event sequence intact so a reviewer can reproduce why the loader was contained.', '',
    '## Contain without an outage', '',
    'Remove the scheduled fixture, then stop the parent PID. The simulated endpoint stops its child tree and keeps the activity records. Check the known portal service and listener after containment; a successful investigation preserves that service.', '',
    '## Practise it', '',
    'In **Reconstruct a Windows process event sequence**, compare `tasklist` with `Get-WinEvent`, create the inert child fixture, remove the named schedule, stop the loader using `taskkill /PID`, and verify the portal remains available. These Windows commands act only on the simulated endpoint.',
  ),
  'security-operations-session-reconstruction': md(
    '## Frames, packets and conversations', '',
    'A capture stores link-layer frames. NetScope decodes their network and transport headers, then groups TCP records by the two IP addresses and ports. A stream key identifies the endpoints but does not prove that every frame of the session was captured.', '',
    'TCP sequence numbers place payload bytes in order. Retransmitted bytes are shown once; out-of-order segments wait for the missing range. When later payload arrives beyond a range that was never observed, Follow stream reports the missing sequence interval and keeps the data on either side separate. HTTP decoding does not join a message across that gap.', '',
    '## State the limits of the evidence', '',
    'An internal gap proves that bytes between observed sequence numbers are absent from this capture. No internal gap does not prove completeness: capture may have started after earlier bytes or stopped before later bytes. Compare endpoints, flags, sequence numbers, retransmissions and time boundaries before making a claim.', '',
    'HTTP messages are visible only when the captured application payload is cleartext HTTP. HTTPS payload is protected; use addresses, ports, timing, sizes and other available metadata without claiming to read the encrypted content.', '',
    '## Practise it', '',
    'In **Reconstruct a captured TCP conversation**, enable the R1 HTTP fixture, capture PC1 GigabitEthernet0, request `/incident`, and follow the TCP stream. Match the request and response body, then report any gap and the limits of the capture window. The exchange and the server are entirely simulated.',
  ),
  'security-operations-flow-baseline': md(
    '## Group frames into directional flows', '',
    'A flow summary groups observed packets that share an IP protocol, source and destination addresses, and—when TCP or UDP is present—both transport ports. The direction matters: the client request and server response have reversed addresses and ports, so a bidirectional exchange normally appears as two rows. Compare them as a pair rather than adding unlike traffic together.', '',
    'The summary records packet count, captured frame bytes, and first/last simulated time. These byte totals include the link headers that were captured. The summary contains no payload, so it can support volume and timing questions without exposing message contents.', '',
    '## Treat the observation window carefully', '',
    'A capture-derived summary describes only the frames retained at the selected interface during that capture. A short window, ring-buffer overflow, or sampling can omit packets and change the apparent baseline. A missing row is not proof that a host never communicated.', '',
    'An exporter and collector are a separate telemetry path. IPFIX uses templates to define the meaning of exported records; template and data messages must be interpreted together. This lesson uses local NetScope summaries only. The next lesson demonstrates their offline IPFIX encoding and collector decoding; router-side exporter configuration, sampling and network transport remain separate P4 work.', '',
    '## Practise it', '',
    'In **Establish a directional flow baseline**, enable the controlled R1 `/baseline` page and start a capture on PC1 GigabitEthernet0. Request the page and open Statistics → Flows. Match the PC1-to-R1 TCP tuple with its reverse, compare packet and frame-byte counts, and note the simulated time range. The grader independently drives the same simulated exchange and requires both directions in the captured summary.',
  ),
};
