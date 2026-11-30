import type { LessonTheoryMap } from '../../contracts/curriculum.js';

const md = (...lines: string[]): string => lines.join('\n');

export const SECURITY_OPERATIONS_THEORY: LessonTheoryMap = {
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
};
