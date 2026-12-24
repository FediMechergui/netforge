# P4: security simulation and courses

Implementation brief, 2026-11-24; implementation evidence updated 2026-12-18. **In progress; no completed P4 course or release is claimed.**

The product owner authorized the full roadmap through P5. This brief implements `netforge-spec.md` sections 2.5-2.7 and 11, plus the P4 deferrals in `ARCHITECTURE-P3.md` section 12.1 and `ARCHITECTURE-P3C.md` section 12. It does not reduce those requirements. P3c supplies working protocol, ACL, storage, capture and grading foundations; P3b supplies classroom persistence, collaborative sessions and submissions.

## Course identity and traceability

Four original courses are required: **Security foundations** (`security-foundations`), **Security operations** (`cyberops`), **Network defense** (`network-security`), and **Ethical assessment** (`ethical-hacker`). The old `security` landing card redirects to the security course collection once all four are available. Existing course and lab URLs continue to resolve.

The repository's “CyberOps Associate” wording is historical. Cisco currently calls the associate certification **CCNA Cybersecurity**, with exam **200-201 CCNACBR v1.2**. Retain `cyberops` as a stable internal ID; show the current name in alignment information. This is an independent teaching implementation. [Cisco certification and training information](https://www.cisco.com/site/us/en/learn/training-certifications/certifications/cybersecurity/ccna-cybersecurity/exams-and-training.html).

Objective records use internal stable IDs, an original outcome, course/lesson/lab references, prerequisites, fidelity (`simulated`, `conceptual`, or `manual-rubric`) and separate external blueprint references with a version and verification date. Changing an external exam label cannot rename stored learner progress. Every configure, investigate or troubleshoot outcome requires a graded exercise; concepts require an interactive activity with an assessment. Optional videos never substitute for instruction or practice.

## Engine and persistence decisions

1. Keep the deterministic TypeScript engine and its discrete-event scheduler. Add security state through typed requests, actions, tables and journal operations. No operating-system command, host socket, dynamic script evaluation or browser fetch belongs in a simulated attack. The platform's real HTTP transport remains outside the simulator's module graph.
2. A range document extends the existing lab with a versioned target allowlist, fixture vulnerabilities, scenario schedule, learner role, allowed actions, asset values, scoring rules and evidence requirements. Validate it atomically before replacing a world. All imported identifiers and relationships are validated; bound entities, events, packets, evidence bytes and scenario length.
3. Endpoint state contains fixture users/groups, file metadata and content, permissions, parent-linked processes, services, sockets, scheduled jobs, application allowlists, host firewall policy, protection state and audit records. Store fixture paths in the simulated filesystem only. Shell commands manipulate this state through explicit handlers; they never execute on Windows/Linux outside the simulation.
4. Attack actions are declarative scenario transitions. A transition names its prerequisites, target, observable traffic, state effects, detection evidence and possible defenses. Replay uses seeded timing and journaled choices. Failed prerequisites produce an explainable failure without changing the target. Cancel, quarantine, patch, shutdown and reset cancel owned timers and pending actions.
5. Defensive services consume real simulated packets and endpoint events. IDS and firewall decisions carry rule provenance into trace/capture. Alerting is distinct from blocking. Deny-all is never sufficient to pass a defense lab: legitimate traffic, business service and evidence checks remain required.
6. Export/import includes persistent range fixtures and learner evidence, with a schema migration and size limits. Runtime sockets, active attack jobs and transient alerts rebuild from the replay journal or a validated checkpoint, not unchecked object deserialization. Every graded clone starts from an immutable submission with the same seed and simulated clock.
7. Add catalog capabilities and process registrations only after staged acceptance. Existing P1/P2/P3 defaults and digests remain frozen. A P4 build stage does not imply a new defaults profile; introduce a profile only for a documented behavioral default that cannot be configuration driven.

## Feature delivery units

| Unit | Required implementation | Required evidence |
|---|---|---|
| SEC-01 Endpoints | Linux/Windows command subsets, process tree, filesystem and DAC/MAC/RBAC/ABAC examples, event viewer/journal, services, host firewall, allowlisting, AV/EDR quarantine | Permission-denied, parent/child lifetime, restart, export/import and quarantine tests; usable endpoint desktop |
| SEC-02 Range runtime | Red, blue, purple and instructor/class roles; target scope; bounded action scheduler; scoring; assessment report; reachability/trust graph | Out-of-scope target rejection, deterministic replay, cancel/reset, role redaction, alternate successful defenses |
| SEC-03 Packet completeness | IPv4 fragmentation/reassembly, first-fragment transport parsing, fragment capture and overlap policy, reassembly timeout; IPv6 guards and supported extension-header processing | Exact fragments, missing/duplicate/overlap cases, DF/PTB behavior, resource bounds, prior packet digests |
| SEC-04 Identity | Local AAA, RADIUS, TACACS+, authorization/accounting, CLI roles/views, exec timeout, login block-for, SSH policy, CoPP; 802.1X/NAC posture | Fallback ordering, server outage, reject versus timeout, session expiry, unauthorized command refusal and accounting records |
| SEC-05 Access defense | Existing snooping/DAI/IPSG/port security/storm control plus PVLAN, RA/DHCPv6 guard, ND inspection, time-based and reflexive ACLs | Authorized traffic survives; spoofed/rogue traffic is blocked; clock boundaries and reflexive entry expiration |
| SEC-06 Firewalls and sensors | Stateful zones/zone-pairs/class-policy maps; session viewer; app-ID and URL-policy mock; IDS/IPS signature subset and anomaly windows; honeypot | Stateful return traffic, unsolicited traffic, teardown/timeout, rule order, inline/promiscuous behavior and false-positive tuning |
| SEC-07 Telemetry | NetFlow/IPFIX exporter/collector, RSPAN, session reconstruction, normalized endpoint/network logs, SIEM query parser, saved searches, correlation, dashboards, triage queue | Flow/template lifecycle, loss, bounded retention, query validation, reproducible correlations and alert-state transitions |
| SEC-08 Cryptography and VPN | Key exchange, encryption/hash/signature and PKI/TLS visualizers; certificate hierarchy/lifecycle; IKEv1/v2 negotiation, crypto maps, remote-access SSL VPN, IPv6 over IPsec VTI | Wrong-key/identity/transform failures, expired/revoked certificate examples, protected-path and cleartext-leak tests; simulated crypto clearly identified |
| SEC-09 Attacks | Every attack family below; defense interaction; dedicated evidence/visualization for each action | Success and failed-precondition worlds, targeted countermeasure, normal-traffic control, bounded run and replay |
| SEC-10 Investigation | Timeline correlation, ATT&CK/Diamond mapping, incident phases, chain of custody, evidence hashing, containment/recovery, report export | Evidence ordering and integrity, preserved originals, scoring explanation, report reopen/export and instructor rubric |
| SEC-11 Deferred services | PPPoE client/server with Dialer/Virtual-Access and MTU 1492; passive FTP; firewall storage/recovery | Discovery/session teardown, retry bounds, transfer authentication/errors, saved config round-trip |

SEC-09 must cover the complete specified library. The following list is the coverage inventory, not a menu of optional modules:

- Recon: ping sweep; SYN, connect, UDP, FIN and Xmas scans; fixture OS fingerprint and banner; DNS enumeration/zone transfer; default-community SNMP walk; discovery-protocol leak; OSINT fixture.
- Access layer: CAM overflow, ARP poisoning/MITM, DHCP starvation/rogue server, switch spoofing/double tagging, STP root hijack, CDP flood, rogue AP/evil twin and deauthentication.
- Network/transport: address spoofing, ICMP redirect, smurf, SYN flood, fragmentation evasion, TCP hijack and RST injection.
- Applications: DNS poisoning/tunnelling, fixture HTTP injection, mock-login credential stuffing/spraying/brute force with rate limits and lockouts.
- Malware/availability: worm propagation, fixture ransomware effects and recovery, botnet C2, DNS/ICMP/HTTPS exfiltration, volumetric and DNS/NTP reflection, CPU/memory/session exhaustion and distributed scheduling.
- Wireless: fixture handshake/PMKID cracking timing, karma/evil twin and interference/jamming. No real credential-cracking or exploit engine is introduced.

Each action supplies a visualization model, accessible textual equivalent, pause/step/replay controls, packet/state links and a countermeasure comparison. An attack label that only toggles an “infected” badge cannot satisfy this unit.

## Lesson and exercise inventory

These are original lesson/outcome groupings. Each row is a required lesson with its named graded exercise. Split a row into additional lessons if its reading, interaction and verified video exceed 45 minutes; preserve its stable objective and exercise IDs. Full theory, commands, expected observations, misconceptions, hints, solution walkthrough and adverse examples are authored with the implementation. Counts are derived from the registry at delivery, not advertised from this plan.

| Course / lesson key | Learner outcome | Exercise ID and assessed result |
|---|---|---|
| Foundations / assets | Identify assets, CIA impact and trust boundaries | `sec-assets`: explain an asset/risk graph using a rubric |
| Foundations / threats | Distinguish threat, vulnerability, exploit and control | `sec-threat-model`: choose and justify layered controls |
| Foundations / identity | Compare DAC, MAC, RBAC and ABAC | `sec-access-matrix`: grant only the required fixture permissions |
| Foundations / hardening | Reduce exposed services and privilege | `sec-host-baseline`: harden a host while retaining its service |
| Foundations / malware | Recognize propagation, ransomware and C2 behavior | `sec-malware-patterns`: classify fixture process/network evidence |
| Foundations / people | Recognize social engineering and report it | `sec-social-engineering`: complete branching decisions and escalation |
| Foundations / hashing | Use hashes and signatures to establish integrity | `sec-integrity`: detect altered evidence and select a valid signature |
| Foundations / keys | Explain symmetric/asymmetric exchange | `sec-key-exchange`: reconstruct the permitted key/message sequence |
| Foundations / certificates | Validate a chain, identity, time and revocation | `sec-certificate-chain`: repair a fixture chain without bypassing validation |
| Foundations / tls | Explain authenticated encrypted sessions | `sec-tls-handshake`: diagnose negotiation and certificate failures |
| Foundations / recovery | Select backup, isolation and recovery controls | `sec-recover-workstation`: restore service and preserve evidence |
| Foundations / triage | Report a small incident with evidence | `sec-first-incident`: correlate events and submit a defensible report |
| Operations / linux | Investigate users, permissions, processes and journals | `soc-linux-processes`: identify an unauthorized process and its origin |
| Operations / windows | Investigate process trees and event records | `soc-windows-events`: reconstruct fixture logon/process activity |
| Operations / capture | Interpret frames, packets and transport sessions | `soc-session-reconstruction`: rebuild a conversation with missing-packet caveats |
| Operations / flows | Interpret flows, sampling and exporter state | `soc-flow-baseline`: find an anomalous host without relying on payload |
| Operations / signatures | Write and test the supported IDS rule subset | `soc-signature`: detect the target fixture and retain benign traffic |
| Operations / anomalies | Tune thresholds and false-positive handling | `soc-anomaly-window`: tune a window against two labeled workloads |
| Operations / siem | Query normalized endpoint and network records | `soc-log-query`: answer bounded evidence questions from stored searches |
| Operations / correlation | Build a cross-source timeline | `soc-correlate`: link login, process, DNS and flow records |
| Operations / arp-dhcp | Identify access-layer deception | `soc-lan-investigation`: distinguish ARP poisoning and rogue DHCP evidence |
| Operations / dns | Investigate poisoning, tunnelling and beaconing | `soc-dns-investigation`: identify indicators and legitimate exceptions |
| Operations / http | Analyze fixture web injection and authentication abuse | `soc-web-investigation`: establish affected requests and accounts |
| Operations / encrypted | Use metadata without inventing encrypted payload visibility | `soc-encrypted-exfiltration`: justify a finding from timing, endpoints and flows |
| Operations / frameworks | Map evidence to a kill chain and Diamond relationships | `soc-attack-map`: link observed actions to technique references with confidence |
| Operations / containment | Choose proportionate containment and recovery | `soc-containment`: stop the active fixture while preserving business access |
| Operations / evidence | Preserve originals and chain of custody | `soc-evidence`: collect, hash, annotate and export evidence |
| Operations / capstone | Investigate and report an unfamiliar range | `soc-capstone`: complete triage, containment, recovery and report rubric |
| Defense / aaa | Implement local/server authentication and accounting | `def-aaa`: valid access, denied access, fallback and audit checks |
| Defense / device-access | Restrict command privilege and management exposure | `def-management`: roles, lockout, timeout, SSH and CoPP checks |
| Defense / nac | Admit endpoints according to identity and posture | `def-nac`: authorized, guest, rejected and changed-posture cases |
| Defense / access-layer | Stop spoofing and resource abuse on switch ports | `def-access-layer`: DAI/IPSG/snooping/port-security/storm controls |
| Defense / segmentation | Isolate tenants and untrusted endpoints | `def-pvlan`: required gateway/service access with lateral isolation |
| Defense / ipv6 | Protect first-hop IPv6 control traffic | `def-ipv6-guard`: legitimate ND/DHCPv6 with rogue RA/server refusal |
| Defense / dynamic-acl | Apply schedules and return-traffic rules | `def-dynamic-acl`: time boundaries and reflexive session expiration |
| Defense / zones | Build and diagnose stateful firewall policy | `def-zones`: stateful return path and unsolicited-flow denial |
| Defense / app-policy | Combine application and URL policy | `def-application-policy`: allowed business apps and blocked fixture access |
| Defense / ips | Use inline prevention with evidence | `def-ips`: specific prevention, benign controls and false-positive tuning |
| Defense / telemetry | Place sensors and collect useful records | `def-sensors`: SPAN/RSPAN and flow/log collection without loops |
| Defense / site-vpn | Configure and troubleshoot site protection | `def-site-vpn`: IKE/crypto-map negotiation and no cleartext leak |
| Defense / remote-vpn | Apply identity and access policy to remote users | `def-remote-vpn`: authorized access, revoked user and split-route behavior |
| Defense / endpoint | Contain endpoint activity with layered policy | `def-endpoint`: quarantine, firewall and allowlist without deleting evidence |
| Defense / services | Secure and diagnose transferred files and access sessions | `def-service-transfer`: authenticated FTP and PPPoE lifecycle/MTU |
| Defense / capstone | Defend and recover a small enterprise | `def-capstone`: scored red/blue workload with preserved normal services |
| Assessment / scope | Define authorization, scope and rules of engagement | `eth-scope`: reject outside targets and complete the scope activity |
| Assessment / recon | Build an asset inventory from permitted evidence | `eth-recon`: OSINT, DNS, banners, discovery and SNMP fixtures |
| Assessment / scanning | Interpret five scan modes and incomplete observations | `eth-scanning`: classify reachable, closed and filtered services |
| Assessment / access-layer | Demonstrate trust failures and their countermeasures | `eth-lan-range`: observe CAM/ARP/DHCP/VLAN/STP cases and verify controls |
| Assessment / transport | Explain state, fragmentation and injection weaknesses | `eth-transport-range`: fixture transport attacks and correctly bounded defenses |
| Assessment / applications | Assess fixture web and authentication weaknesses | `eth-application-range`: controlled transitions, lockouts and remediation |
| Assessment / wireless | Analyze wireless identity and availability failures | `eth-wireless-range`: fixture capture, evil twin and interference evidence |
| Assessment / privilege | Trace a fixture privilege escalation chain | `eth-privilege`: satisfy explicit permissions/preconditions and stop at scope |
| Assessment / persistence | Find scheduled persistence and C2 evidence | `eth-persistence`: identify artifacts, contain and prove cleanup |
| Assessment / exfiltration | Demonstrate and detect simulated data movement | `eth-exfiltration`: bounded DNS/ICMP/HTTPS fixture transfer and controls |
| Assessment / availability | Measure a simulated availability attack and mitigation | `eth-availability`: restore legitimate service under bounded hostile load |
| Assessment / reporting | Retest findings and communicate residual risk | `eth-report`: reproducible evidence, severity rationale, remediation and retest |

## Delivery gates

- P4-A: immutable contracts, schema migration, endpoint/range state and bounded parser tests. UI remains staged.
- P4-B: identity, access controls, firewall and fragmentation; protocol/unit/negative tests plus prior replay guards.
- P4-C: telemetry, sensors, crypto/VPN and deferred services; real packet paths and persistent state verified.
- P4-D: complete attack inventory, visualization models, range roles and incident workflow; cancellation, bounds and no-egress architecture test.
- P4-E: all lesson/exercise rows authored and registered, every objective covered, solved/unsolved/wrong-answer acceptance and deterministic grading.
- P4-F: six checks, slow/gate, built-browser walkthrough of each course, import/export/replay, keyboard/accessibility checks and classroom grading. Only this gate changes course status to available.

## Implementation evidence

### P4-E classroom grading checks — 2026-12-18

Every published cybersecurity exercise has a deliberate mistake in `apps/platform/scripts/verify-course-grades.mjs`. The script lists the specific tasks that must lose points. It requires a score above zero and below the maximum, then compares every task with an independent replay in a disposable school grader. Where correct work would leave durable evidence on the workstation, the wrong answer starts from a fresh copy of the same lab.

- Security Foundations checks for an unsupported claim that approval proves the fix worked, an untested access denial and a missed scan.
- Security Operations checks for a retained scheduled job, a wrong page, incomplete flow monitoring, an unverified package, incorrect source records and a premature benign disposition. The last case still includes a saved handoff so that the content must stand up to review.
- Network Defense checks the published policies with changes to port roles, bindings, rule order, visibility and tunnel protection. A guard is removed from the port that actually receives the unwanted advertisements. A one-direction mirror loses the reply.
- Ethical Assessment checks scope, inventory reconciliation and retest dispositions. In the control review exercises, applying every available restriction interferes with a required service. The student must preserve that service as well as address the finding.

These are simulator-only checks. Four required Network Defense exercises and the remaining P4 feature and release requirements are still open.

### Platform foundations and early course checks

P4-A has passed its foundation checks. Topology 1.5 persists bounded endpoint and range checkpoints, assigned identities, scope acceptance and finite pending actions. Prior schema fieldsets and export bytes remain frozen. Endpoint and range work share the simulation scheduler, power lifecycle and input journal; invalid checkpoints are refused before replacing a world. The endpoint desktop runs real permission-checked shell commands, lists processes/files/services/activity, and exposes protection, allowlist and host firewall policy controls. Changing policy, disabling users, quarantine and service changes retain their audit records. The classroom server enforces the published learner identity and device leases; saved work is verified by replay.

The curriculum exposes Security Foundations as **in progress** with all twelve planned lessons and their twelve linked graded exercises. Forty stable objective records map every task, including a combined DAC/MAC/RBAC/ABAC access lab with model-specific grants and denials. The host-hardening exercise enables an application allowlist and endpoint protection, quarantines an authored inert indicator, and verifies that the approved service process and simulated listener remain. A new `endpoint(name)` helper makes endpoint snapshots available to the bounded, read-only lab expression grader; property access uses own data fields and shares the expression operation budget. This completes the authored foundations lesson inventory, not the SEC-01 endpoint feature unit, all other security course inventories, or any P4 release gate.

Verification on 2026-11-27: the Security Foundations acceptance file passes **13 cases**, covering lesson/lab/objective registration, unsolved/incorrect/solved case reports, all four endpoint access models, and service-preserving host hardening. The endpoint policy shell suite passes **5 cases** and engine TypeScript passes. The course remains in progress; its remaining P4 content, feature units, and release gates are still required.

Security Operations is an **in-progress** course with six registered lessons: `soc-linux-processes`, `soc-windows-events`, `soc-session-reconstruction`, `soc-flow-baseline`, `soc-ipfix-template` and `soc-router-export`. The first two exercises correlate scheduled fixture, parent/child process and containment records; remove the scheduled entry; stop the loader tree; and verify the portal remains available. Endpoint Shell exposes `spawn PARENT_PID FILE [ARGS]` on both simulated operating systems. It starts a child only under a running process owned by the selected endpoint principal; stopping its parent ends the child tree and records both events. The capture lessons use controlled HTTP fixtures and real simulated frames; the flow baseline checks both directions, tuple fields, counters and time boundaries from a bounded capture.

Verification on 2026-11-30: the Security Operations acceptance file passes **4 cases** for lesson/catalog/objective registration, Linux and Windows solved/unsolved/partial process triage, event ordering, service continuity, and a solved/unsolved/wrong-answer HTTP reconstruction lab. The endpoint policy and process-shell suite passes **7 cases**, including cross-platform parent/child authorization, termination and service restart. Engine TypeScript passes. Security Operations remains in progress and no P4 release gate is claimed.

The session-analysis work improves the existing NetScope TCP reconstruction contract. Each followed TCP conversation now reports internal missing sequence ranges as per-direction byte intervals. Follow stream splits displayed chunks at a gap and does not decode an HTTP message across missing bytes; the view explains that no internal gap cannot rule out data before the capture began or after it ended. The schema-validated `captureStream` assertion grades a bounded `http.get` against an isolated simulator clone's real capture. `soc-session-reconstruction` asks learners to enable `ip http server`, add the controlled `/incident` response, capture PC1 traffic, match the request and response body, and interpret completeness limits. This covers the capture/session inventory row.

The new `captureFlow` assertion drives the same isolated HTTP-client path and reads the actual capture-derived flow summaries. It requires a paired request/response TCP tuple, packet and captured-frame-byte thresholds, valid simulated-time boundaries, a bounded record set and no capture or flow-summary truncation. `soc-flow-baseline` uses it to compare the two directions at PC1 GigabitEthernet0. These local summaries contain no payload and are not router exports. A separate offline lesson encodes eligible rows as IPFIX v10 Template/Data messages and decodes them in a bounded browser-local collector. The follow-on `soc-router-export` exercise uses a different checker: it configures a router exporter and ingress monitors, drives an actual HTTP exchange, then checks sampled template/data messages arrived through simulated UDP and that the remote router decoded both TCP directions with the configured observation domain and sampling element. RSPAN, IDS signatures, normalized endpoint/network logs, SIEM search and correlation, evidence handling, the other CyberOps inventory rows and the capstone remain required.

Verification on 2026-11-30: capture reassembly, CyberOps scenario, lab schema and checker registry pass **104 engine tests across four files**; optional-contract and curriculum checks pass **497 tests across two files**. NetScope's follow-stream UI suite passes **25 tests**. Engine and web TypeScript checks pass. These checks complete this session-analysis slice, not SEC-07, the CyberOps course or the P4 gate.

NetScope Statistics also presents directional, interface-scoped TCP/UDP/IP flow summaries derived from captured frames, with the available IP tuple, protocol number, packet count, captured frame bytes and first/last simulated time. The extra summary is capped at 10,000 unique flows per query and announces when the cap is reached. This supports local traffic-volume comparison without retaining payload in the summary. It is explicitly a capture-derived view, distinct from the router exporter and collector.

The offline IPFIX codec and in-browser collector group eligible IPv4/IPv6 flow rows into Template Sets (IANA endpoint address, protocol, optional transport ports, packet delta, IP octet delta and optional sampling interval) and Data Sets, with separate template IDs for address family, transport ports and sampling. The collector validates message/set lengths, requires templates before data, scopes templates to observation domains, expires stale templates, reports data-record sequence discontinuities and bounds retained records. IP octet totals are derived from decoded IPv4 total length or IPv6 base-header plus payload length; Ethernet-inclusive frame bytes are not placed in `octetDeltaCount`.

`soc-ipfix-template` adds a registered lesson and graded lab. It captures a successful fixture HTTP response, generates an offline Template/Data message pair, and verifies the observation domain, IPv4 TCP template 256, both directions, counters and collector retention. The learner can inspect ordered fields and message bytes in the browser-local panel. This exercise does not configure a router exporter, sampling, UDP transport or a remote collector. It is an IPFIX format/collector slice, not completion of SEC-07.

Verification on 2026-11-30: the offline codec/collector, schema, registry and CyberOps acceptance pass **92 tests across four files**, including actual simulated-UDP delivery and CLI inspection of the decoded remote records. Engine and web TypeScript checks and the production build pass. The Netlify release is deferred until P4 catalog activation makes the P4 exporter process available at runtime; pushing the source alone would expose a nonfunctional lab. This work does not complete SEC-07, the CyberOps course or the P4 release gate.

Verification on 2026-11-26: engine fast **8,592 tests / 639 files** passed before the desktop and policy controls (`.p4-foundation-engine-fast.log`); subsequent schema/catalog/security checks passed **481 tests / 24 files** (`.p4-desktop-engine-tests.log`), and the final endpoint/range/world/policy checks passed **50 tests / four files** (`.p4-policy-engine-tests.log`). Engine and web TypeScript pass (`.p4-policy-*-tsc.log`); platform TypeScript passes (`.p4-desktop-platform-tsc3.log`). Web verification covered **1,836 tests / 154 files**: two expected API/panel inventory updates were corrected, and all ten tests in those files pass (`.p4-desktop-web-all.log`, `.p4-desktop-web-fix.log`). The final desktop/worker checks pass **30 tests** (`.p4-policy-web-tests.log`). Platform evidence/classroom verification passes all **17 cases** across the full run and corrected restart-state assertion (`.p4-desktop-platform-tests.log`, `.p4-desktop-runtime-fix.log`). Production web and platform builds pass. The maintained browser walkthrough imports Linux and Windows fixtures, accepts scope, exercises account permissions, changes policy, quarantines a file, stops/restarts services, saves/reopens a 1.5 JSON checkpoint and uses a small laptop canvas with no page errors (`.p4-policy-browser.log`; `.netforge/qa/security-endpoint`). Oversized desktop windows now fit their canvas on open and resize.

Fidelity and remaining work: socket requests are still distinct from established simulated transport; packet adapters must report real outcomes. Loading a security checkpoint preserves endpoint/range state and its absolute clock, while network protocol daemons reboot at that clock. The input journal is the full-network replay mechanism. Quarantine uses authored indicators, and the shell never executes host commands. MAC examples enforce no read up and no write down; all selected access models must permit an operation. Shared teams currently use one published learner actor; separate participant red/blue assignment, instructor range controls and private multi-actor projections remain P4-D work. Packet integration, scoring, attack inventory, investigation tools and all four security courses remain required. No P4 course or final release gate is complete. The running school Compose deployment retains its verified P3b build; these P4 sources have not been deployed to it.


## Packet implementation evidence (2026-11-26)

IPv4 egress fragmentation and destination/NAT-boundary reassembly are integrated with physical links, ARP resolution and GRE/IPsec tunnel MTUs. IPv6 destination reassembly, atomic-fragment independence, overlap rejection, ND fragment refusal and supported extension-option processing are implemented. Both network and host consoles expose simulator enable/overlap controls and live reassembly state. See [packet reassembly](PACKET-REASSEMBLY.md) for exact behavior, limits and primary standards references. Planned command objective tags are `CYBEROPS.capture.fragments` and `CYBEROPS.capture.ipv6`; they do not claim that the associated course is authored yet.

The fast run covered 8,631 tests / 646 files: 8,619 passed immediately, and all 12 CLI inventory/metadata failures were corrected. All 221 tests in the nine affected files pass. The 380 slow/replay/digest tests pass, preserving the historical packet evidence. Engine/web TypeScript and the production web build pass. `apps/web/test/browser/security-fragments.mjs` passes actual UI import, console-generated fragmented echoes, destination counters, configuration controls and JSON export; screenshots and results are in `.netforge/qa/security-fragments`.

Security sensor handling, attack actions and graded exercises remain required. This evidence completes the implemented packet-path slice, not P4-B, SEC-03 as a whole, any course or the P4 release gate. These sources remain staged locally and are not deployed to the running school.


## IPv6 first-hop implementation evidence (2026-11-26)

RA Guard, DHCPv6 Guard and Neighbor Discovery inspection now run before CAM learning and forwarding. Named policies, live packet counters, static ownership bindings, explicit bounded first-claim learning, link/configuration cleanup and shared scheduler expiry are implemented. Extension-header inspection reads the complete packet, including chains beyond the presentation decoder limit. Real SLAAC, DHCPv6 and ping remain functional while rogue advertisements, server replies and neighbor-cache poisoning are refused. See [IPv6 first-hop security](IPV6-FIRST-HOP-SECURITY.md) for commands, bounds and fidelity.

The fast run covered 8,669 tests / 651 files: 8,668 passed, and the expected drop-reason error inventory was corrected. All 63 tests in the final affected schema/world files pass, including an additional exact input-journal replay check. All 380 slow/replay/digest tests pass. Engine, web and platform TypeScript and the production web build pass. The web run covered 1,837 tests / 154 files: 1,836 passed; the vocabulary inventory was corrected and its full 40-test file passes. Evidence: `.p4-ipv6-security-engine-fast.log`, `.p4-ipv6-security-final-focus2.log`, `.p4-ipv6-security-engine-slow.log`, `.p4-ipv6-security-web-all.log`, `.p4-ipv6-security-web-fix.log`.

The maintained built-browser walkthrough `apps/web/test/browser/security-ipv6.mjs` passes import, diagnosis of a blocked real router, policy correction, client autoconfiguration, five successful pings, live binding/counter inspection and JSON export without page errors. Evidence: `.p4-ipv6-security-final-browser.log` and `.netforge/qa/security-ipv6`. These checks complete the first-hop implementation slice. Identity/firewall work, all P4 course content and the final P4 release gate remain required; the running school still uses the verified P3b build.

## Private VLAN implementation evidence (2026-11-26)

Primary, isolated and community VLANs, host/promiscuous ports, private trunks, primary SVI mappings, configuration/show commands and inspector metadata are implemented. Forwarding enforces isolation for broadcast, multicast, unknown and known unicast before egress; ordinary access ports and incomplete private configurations cannot bypass it. Standard trunks carry the direction on real VLAN tags, private trunks interoperate with ordinary switches/routers, and static/LACP/PAgP bundles preserve mappings. Primary spanning-tree and MAC domains, mapping changes and DHCP snooping/DAI/IPSG coexistence are verified. See [private VLAN behavior and fidelity](PRIVATE-VLANS.md).

The engine fast run covered **8,694 tests / 655 files**: two failures exposed a CLI help inventory change and a priority-tag provenance regression. Both were corrected. The final focused run covered **102 tests / eight files**; one newly added DHCP fixture used the wrong host command, and all eight world tests pass after correcting it (`.p4-pvlan-engine-fast.log`, `.p4-pvlan-final-focus.log`, `.p4-pvlan-world-final.log`). These runs include 28 new private VLAN cases. All **380 slow/replay/digest tests / 17 files** pass (`.p4-pvlan-engine-slow.log`), and all **1,838 web tests / 154 files** pass (`.p4-pvlan-web-all.log`). Engine/web/platform TypeScript and the production web build pass.

The maintained browser walkthrough `apps/web/test/browser/security-private-vlan.mjs` passes import, role/mapping inspection, shared-service access, isolated-peer refusal, community access, live reassignment, port inspection and JSON persistence without page errors (`.p4-pvlan-final-browser3.log`; `.netforge/qa/security-private-vlan`). Terminal and inspector screenshots were visually checked. Reflexive ACL implementation is recorded in `DYNAMIC-ACLS.md`; its new course exercise still needs acceptance and browser checks. The other P4 units, all remaining course content and the final release gate remain required. These sources remain local; the running school retains the verified P3b build.

The curriculum now exposes Network defense as **in progress**. Its first lesson links to `def-pvlan`, a routed topology with isolated clients, two community groups, a promiscuous router attachment and a web server. Grading checks the primary/secondary roles and associations, each port's role and mapping, successful TCP/80 service access from every client, allowed same-community traffic, and VLAN-filtered isolated/cross-community traffic. Three stable `P4.ND.segmentation.*` objectives map to the lab tasks.

The second lesson links to `def-ipv6-guard`. It places an authorized router/DHCPv6 server and a rogue router/server on separate switch ports, requires the client to renew, and checks the trusted lease/default router, continued IPv6 reachability and actual RA/DHCPv6 drops on the rogue port. Three stable `P4.ND.ipv6.*` objectives map to its tasks.

The third lesson links to `def-dynamic-acl`. It requires matching named `reflect` and `evaluate` entries on opposite directions, proves an outbound HTTP session and its return packets match those entries, checks the created reverse-flow snapshot, advances only the grader clone past the idle timeout, and requires an unsolicited server connection to be denied at R1. Three stable `P4.ND.acl.*` objectives map to its tasks.

The fourth lesson links to `def-access-layer`, the existing snooping/DAI/source-guard exercise published with a Network Defense course-local ID. It checks the trusted DHCP uplink, real client binding, static server binding, forged ARP drop, source-guard drop, and broadcast threshold while preserving allowed access. Three stable `P4.ND.access-layer.*` objectives map to its tasks.

The fifth lesson links to `def-management`, the existing secure-device-access exercise under a Network Defense ID. It covers SSH-only transport, local administrator accounts, source-restricted vty access, successful/refused sessions and unused ports. Three `P4.ND.management.*` objectives map to assessed tasks. The sixth lesson links to `def-site-vpn`, the IKEv2/IPsec site-to-site exercise. It checks peer profiles, both security associations, useful protected connectivity, ESP on the provider path and no private provider routes; three `P4.ND.vpn.*` objectives map to tasks. These two course entries reuse implemented CCNA 3 scenarios and fidelity limits, so they do not complete the planned AAA, CoPP, certificate/PKI, remote-access VPN or advanced firewall requirements. Engine and web TypeScript checks pass; acceptance and browser checks for the newly linked Network Defense lessons have not been run. Network Defense now has six lessons and exercises; its other ten inventory rows, the other courses and all P4 release gates are still required.

The seventh lesson exposes `def-sensors`, a course-local version of the existing monitoring scenario. Five stable `P4.ND.sensors.*` objectives map to restricted polling, live link notification, local SPAN, simulated authPriv configuration and captured v2c visibility. The eighth lesson exposes `def-endpoint`, a course-local version of the endpoint hardening lab; three `P4.ND.endpoint.*` objectives map to prevention, safe quarantine and service continuity. These lessons do not add RSPAN, NetFlow/IPFIX, SIEM, advanced IPS or a separate endpoint agent. Network Defense now has eight registered lessons and exercises; the remaining eight Defense rows and all other P4 courses and release gates remain incomplete. TypeScript checks pass; acceptance and browser checks for these two course links have not been run.

### Remote packet capture and router telemetry

The source switch replaces the observed frame's outer VLAN tag with the configured RSPAN transport tag. Operational trunks carry that tag subject to pruning and per-VLAN spanning tree. Transit switches reserve the VLAN with `remote-span`. They suppress MAC learning for the copies. A destination session strips the transport tag before transmitting on the analyzer port. NetScope exposes that port as a capture shortcut and shows an inactive transport when its VLAN role is removed. The graded `def-rspan` lesson tests this behavior across three switches. The router exporter and remote collector in `soc-router-export` run in the shipping device catalog. Network Defense and Security Operations remain in progress.

### Ethical assessment evidence exercises

Three course labs use the signed exercise scope and the Endpoint desktop. In `eth-scope` learners determine the permitted target and respond to an unsigned scope change. In `eth-recon` learners reconcile an asset register, leases, DNS and a service observation. In `eth-report` they distinguish a deployed change from verified role checks and identify the untested instance. The reviewer account has read-only access to the originals and can revise each answer independently. The assigned learner’s `range().scopeAccepted` and audited source reads are part of the score. Nine learning objectives map to the decisions. Additional assessment techniques and the capstone remain on the roadmap.

### Evidence collection and transfer

`soc-evidence` covers collection, annotation, a two-account handoff and JSON export. The Endpoint desktop verifies the recorded manifest before downloading it. Its SHA-256 covers the original UTF-8 bytes, and a separate digest covers the source, identity, size and ordered custody records. The school grader replays the submitted commands. The evidence course work uses the simulator’s existing bounded endpoint audit log. Export requires a retained collection receipt and an unchanged source. The seven SOC lessons have 23 mapped objectives. Incident dashboards, case correlation and the SOC capstone remain open.

### Log searches and cross-source correlation

The `soc-log-query` and `soc-correlate` exercises use an endpoint log archive with four original record formats. The Log search tool normalizes identity, process, DNS and flow observations and retains source IDs and both clocks. Its exact-match filters include an inclusive start and exclusive end for event time. A saved search reopens the original file under the current principal. Each execution records a receipt covering the source path, source bytes and normalized matches. The grading cases include late delivery, an adjacent shift boundary, two machines sharing a destination and a saved search edited after a correct run. The distinction between occurrence and observation time follows the [OpenTelemetry Logs Data Model](https://opentelemetry.io/docs/specs/otel/logs/data-model/).

### Detection and incident response — 2026-12-16

The Incident desk in the Endpoint workspace adds a source breakdown, a paged UTC timeline, signature and rolling-window tests, evidence selection and a case queue. The parser accepts ARP, DHCP and redacted web records alongside the four earlier sources. An optional flow field indicates known transport protection. The detector operates on stored observations. Each window groups matching observations by host, account or peer, includes both ends of the interval and raises an alert at each qualifying event. An alert carries its supporting observations. A calendar search continues to use an exclusive end.

Each command rereads the selected file under the assigned principal. Reports and reviews require a matching source digest, case owner and revision. The queue holds up to 24 cases per workstation, 16 reviews per case and 16 observation references per review. The first review opens an investigation. The analyst can escalate, resolve or classify a case as benign, then reopen it with a new reason. A saved topology retains the history. The report carries the review history, current supporting records, source hash and report hash. The desktop compares a saved report locally with the corresponding authorized case revision. A hash alone cannot authenticate a report.

The new labs cover `soc-signature`, `soc-anomaly-window`, `soc-lan-investigation`, `soc-dns-investigation`, `soc-web-investigation`, `soc-encrypted-exfiltration`, `soc-attack-map`, `soc-containment` and `soc-capstone`. The last two open with a running simulated job, even on a paused clock. Their checks require preserved executable contents, an isolated process, a removed schedule, continuous portal service and controlled access. The scoped capstone also requires recovery of the archive after containment. The rubric checks record sets, decisions, confidence, required details in the final reason and current export. Instructors should assess the quality of the learner’s reasoning separately.

Security Operations now has 18 lessons with 56 mapped objectives. All 16 planned IDs are present. The grade, save, reopen, replay, negative-answer and edited-report tests cover the nine new exercises. The browser walkthrough lives in `apps/web/test/browser/incident-desk.mjs`. Continuous ingestion, inline packet prevention, the rest of the feature units and the P4 release gates remain open.

### Control review and publishing audit — 2026-12-16

All twelve Ethical Assessment IDs now link to graded exercises. Nine new lessons use a scoped, offline review of original observations. The learner compares controls on a fixed set of inputs, classifies each observation, records a rationale and verifies continued service. The availability exercise consumes a shared budget in arrival order. The wireless exercise compares recovery with indiscriminate disconnection. The controls model the consequences for these examples only. The service exposure exercise interprets five retained record sources. These cases provide defensive training and do not implement active scanning, an offensive range or all of SEC-09.

The Control review pane uses the same sandboxed endpoint commands as the classroom replay. The source contains the original observations, mandate and options. The rubric and control effects are separate. The saved report includes the original evidence, before and after measurements, classifications, owner and reason. Reopening it requires a matching endpoint receipt and a fresh calculation. A stale edit or manual file replacement invalidates the report. A SHA-256 digest supports integrity checks. The school grader verifies the submitted journal. A teacher should assess the reasoning beyond the two required evidence citations.

The catalog test parses the P4 and P5 inventory rows and compares them with published lesson links. Each graded task must resolve to a course objective. The school importer now accepts the IPv6 guard and dynamic ACL documents using the simulated process name in the expression view. The guard probe waits five simulated seconds for address configuration. The private VLAN checks now require the intended port associations and unresolved neighbor addresses on isolated client pairs, alongside successful service and same-community traffic.

After the weekday diagnostic window and library capstone, objective totals are 40 in Security Foundations, 57 in Security Operations, 71 in Network Defense and 60 in Ethical Assessment. Network Defense still needs remote access and file transfer. The remaining feature and release tests are open.

## SEC-11 passive file transfers — 2026-12-24

The simulated workstation and server negotiate IPv4 passive FTP with [RFC 959 control replies](https://www.rfc-editor.org/rfc/rfc959). The server listens on TCP 21 and reserves one of 16 data ports starting at 50000 for each passive request. It admits one data connection from the signed-in peer. The client refuses a changed server address and privileged data ports. Login failure, missing files, transfer errors, revocation and timeouts have separate outcomes.

The desktop client and host console share the same TCP and file storage implementation. An incoming download reaches the local store only after data EOF and a successful completion reply. An upload reaches the server store when the server receives EOF and validates the text. A server configuration change ends all open sessions. Each job has a 90-second simulated deadline. The client supports four concurrent jobs and the server supports 16 sessions.

The supported scope is flat file names, directory listings and UTF-8 files up to 128 KiB transferred in image mode. The server shares its simulated drive with TFTP. Turn off the latter to require authentication. Use disposable accounts because the transfer bytes, saved configurations and input journal can include credentials. The packet summary omits the PASS argument. There are no operating-system files or network connections involved in the exercise.

## SEC-08 remote web access — 2026-12-24

The `def-remote-vpn` lab adds a web portal to the simulated server and a Web VPN mode to the workstation browser. The web client checks the configured portal name, issuer and status before sending a disposable identity. Expired and revoked certificate fixtures fail before sign-in. This is a teaching model of SSL VPN for web applications. It uses simulated TLS markers on TCP 443 and explicit IPv4 host routes for these page requests. It provides no real encryption or operating-system tunnel. DNS, arbitrary applications and the ordinary browser keep their existing behavior.

The internal HTTP request originates on PORTAL after a successful sign-in and an exact page authorization. The edge ACL rejects direct workstation access to RECORDS. Revoking an account closes its live sessions. Changing the identity closes all sessions. Each connection expires after ten minutes of simulated time. Short login and request deadlines, a maximum of 16 connections, bounded records and a 4 KiB response limit keep the exchange finite. Saved configurations retain the rules and training identities. Reopening a topology does not restore a live connection.

The grader verifies the originating device in packet traces, a protected request, successful private and direct responses, a portal refusal before relay, the signed-out path and an active revocation in an isolated copy. The production preview and school browser both completed the keyboard walkthrough at 320 pixels. The school grader matched 0 at entry, 100 after repair and 80 for an active former account. All 56 required cybersecurity lab IDs are now registered. The broader feature and release gates remain open.

## SEC-11 broadband access — 2026-12-24

The `def-service-transfer` exercise joins two LANs over a simulated Ethernet subscriber circuit. The branch Dialer and provider Virtual-Access interfaces discover each other using the [RFC 2516 discovery and session formats](https://www.rfc-editor.org/rfc/rfc2516). PPP negotiates the link, authenticates the subscriber and opens IPCP. The provider allocates an IPv4 address from a local pool. Closing the session releases its peer route. The exercise uses PAP and disposable credentials.

This model binds one provisioned Virtual-Access interface per subscriber on routed Ethernet. A local pool supports up to 256 addresses. The IP MTU is 1492 bytes. In this exercise IPv4 and TCP headers leave 1452 bytes for each TCP segment. Short replies fit without changing the advertised size. The large register exposes a missing adjustment.

Grading uses isolated simulation copies. It checks both ends of the session, reads the complete file, requires an authenticated write refusal with the original file intact and repeats the download on a different session after a reset. The live workstation files and session stay unchanged. The course now has 76 Network Defense objectives. Remote-access VPN is the remaining required Network Defense exercise.

## SEC-02 library branch capstone — 2026-12-24

In `def-capstone` the responder accepts a bounded OPS exercise. The workstation keeps the original audit process and listener, preserves a quarantined training item and starts synchronization after containment. The two local listeners are checked independently of the BOOKS web service. The exercise uses a fixed simulated DRILL workload. It does not assign a second learner or execute host commands.

Each of the three restricted and five routine requests runs on a fresh copy of the network. A red point means a server request arrived, even when the reply failed. A verified block needs a logged firewall drop and an unchanged server counter. An outage cannot earn credit as a block. The blue score checks six tasks, including workstation recovery, page restrictions, prevention and service quality. The review label requires an alert and the help page must stay available.

The Labs panel keeps the first explicit check through dock changes and clears it when the world is replaced. Export includes the first and latest observations for discussion. School grading replays the journal, compares the eight outcomes with the simulator and withholds private paths and labels from assessment feedback.

## SEC-05 scheduled diagnostics — 2026-12-24

Version 2 of `def-dynamic-acl` adds a 20-point weekday maintenance window to the 80 points for the reflexive policy, web replies and unsolicited traffic denial. Each scheduled ping runs in a separate grading copy. The grader changes only R1's clock and checks the matching ACL entry as well as the result. A missing link cannot substitute for an ACL denial.

The probes check the minute before opening, 08:00, the last minute before closing, 09:00, 08:30 on each day of the week and Wednesday noon. Explicitly listing all five weekdays earns the same score as using `weekdays`. The test suite checks the original router state after grading and includes early and late boundaries, a daily schedule and a Monday-only schedule.

## SEC-04 wired admission — 2026-12-18

In `def-nac`, the switch must admit DESK to the staff VLAN, give VISITOR access to the guest portal and keep DENIED off both networks. The two VLANs deliberately share an IP prefix. The task checks access to each service separately so a missing link cannot earn isolation credit by itself.

The PC and switch exchange EAP over LAN on the simulated wire. The switch relays EAP through simulated RADIUS on its management VLAN. The packet framing follows [RFC 3748](https://datatracker.ietf.org/doc/html/rfc3748#section-5.8). NetForge uses experimental type 255 for a teaching method that binds a disposable device key and reported posture to a challenge. This model has no certificate exchange or independent endpoint attestation. The journal can retain commands and the saved keys use reversible encoding. Use disposable lab values only.

The directory verifies the [EAP message and Message-Authenticator](https://datatracker.ietf.org/doc/html/rfc3579) and associates each reply with the [network access server, port and station](https://datatracker.ietf.org/doc/html/rfc3580). It retains at most 128 challenges. Each expires after 30 simulated seconds and can be used once. The `nac user` entries grant no shell access. The Processes tab shows the server decision and lets learners filter and export the switch port list. Neither export includes keys.

Automatic port control supports individual Ethernet access ports. A guest uses the same physical spanning-tree gate as the configured access VLAN. After three unanswered requests, a station that has sent no EAPOL can enter the [guest VLAN](https://www.cisco.com/c/en/us/td/docs/ios-xml/ios/sec_usr_8021x/configuration/xe-3e/sec-usr-8021x-xe-3e-book.pdf#page=44). A rejected identity, failed posture check or directory timeout closes the port in both directions. A change in access clears learned forwarding entries. The exercise uses a 30-second recheck and a two-second server timeout. The grader changes posture and powers off the directory in separate copies, leaving the student's network intact.

## SEC-04 remote login guard — 2026-12-18

The simulated VTY daemon supports `login block-for SECONDS attempts COUNT within WINDOW`, `login quiet-mode access-class LIST` and `show login`. This subset of [remote login protection](https://www.cisco.com/c/en/us/td/docs/routers/ios-xe/security-vpn/security-vpn/m_sec-login-enhance-0.html) shares one failure window across SSH and Telnet. It counts rejected credentials, including authenticated directory rejections. An unavailable server, a refused source or an absent line password does not count as a failed credential.

The interval excludes a failure exactly one window old. The threshold starts a fixed quiet period and clears the failure list. The exception list permits selected IPv4 sources to attempt authentication. The ordinary VTY list and account checks still apply. Missing exception lists fail closed. Existing sessions and the local console remain usable. New connections resume at the exact simulated deadline. The inspector reads simulation time even while the router is idle. Removing the block rule clears its counters and deadline.

The simulator bounds the failure list at 256 entries. It models the rejection window and quiet interval without a separate vendor-specific login delay. See the [Enterprise Core exercise](ARCHITECTURE-P5.md#management-security-and-local-delivery--2026-12-18) for control-plane input policing, segmentation and the isolated recovery drill.

## SEC-04 remote AAA and RADIUS — 2026-12-18

In `def-aaa`, DESK initiates SSH to EDGE. EDGE is the network access device. AUTH is an NFOS router configured as the simulated RADIUS server. Both sides use the ordinary simulator UDP stack, routing and filtering. The service reads the source of each datagram and accepts a request only from a configured client with a matching authenticator. The console remains available locally during recovery.

- On AUTH, configure `radius-server client ADDRESS key LABKEY` using the address of EDGE toward AUTH. AUTH uses its configured user accounts.
- On EDGE, configure `radius-server host ADDRESS key LABKEY`, `radius-server timeout SECONDS` and `aaa new-model`. Choose `aaa authentication login default local`, `group radius` or `group radius local` for the final method list. Configure `aaa accounting exec default start-stop group radius` to send session records.
- Inspect `show aaa servers`, `show aaa history`, `show aaa sessions` and `show aaa accounting`. Processes shows the newest 128 records with account and operation filters. Export includes the filtered events. A missing partner in that window does not prove the other event never occurred.

The wire codec supports Access-Request, Access-Accept and Access-Reject with a User-Name, hidden User-Password, NAS-Identifier and Service-Type subset of [RFC 2865](https://www.rfc-editor.org/rfc/rfc2865.html). This model requires a [Message-Authenticator](https://www.rfc-editor.org/rfc/rfc2869.html#section-5.14) on access exchanges. The [accounting exchange](https://www.rfc-editor.org/rfc/rfc2866.html) carries Start or Stop, a common Acct-Session-Id and elapsed whole seconds on Stop. The lab uses IPv4, UDP ports 1812 and 1813, deterministic request identifiers and authenticators, and disposable training values. Saved configurations use a reversible key encoding and the journal can contain typed values. Never enter school passwords or production keys.

A verified rejection is final. On timeout the client tries configured hosts in order once per host, then uses local recovery only when requested. The model allows 16 peers per role and up to 128 pending transactions. It checks reply origin, port, identifier, authenticator and response type. An accepted directory role overrides a matching local account. Administrative service opens privileged EXEC. NAS Prompt service opens user EXEC and cannot elevate with `enable`. An explicit remote line idle limit applies to AAA sessions. Logout, disconnect or idle expiry ends the session and emits one stop when accounting is active.

The grader tests fresh SSH sessions, checks the privilege on the actual terminal, powers off AUTH in a grading copy and requires a new pair of records on AUTH. Automated tests also exercise invalid authenticators, completion through the second host, SSH idle expiry, CLI abbreviation, configuration export and the six wire datagrams. TACACS+, named views, broader identity and admission features and the other SEC-04 requirements remain open.

## SEC-06 request monitoring and inline prevention — 2026-12-18

The exercise `def-ips` starts with a simulated stock service and an observation rule that matches every visit to the queue. Students narrow the match to an inert training label, add a separate review alert, enable prevention and test six transactions. The five tasks check attachment, prevention, alerting, ordinary traffic and path scope.

Each signature belongs to a directed zone pair. The simulated firewall first validates the session and applies the application policy. On a permitted, complete cleartext HTTP request, signatures compare the method, exact path and a single X-Lab-Tag training label. Only the explicit wildcard `any` skips one of those comparisons. Each field is case-sensitive. The lowest numbered eligible match wins. The label is a classroom input and provides no identity guarantee. The exercise never uses real attack data.

In `sensor mode monitor` a matching block rule records an alert and leaves the request intact. In `sensor mode inline` a block records a drop, the signature number and zone pair. A matching alert still permits delivery. The Processes inspector and `show zone-pair security alerts` expose the result, mode, request and matched signature in the last 48 firewall decisions. A repeated TCP segment shares the recorded disposition. This model requires the simulated zone firewall and its HTTP profile. Inspection on a dedicated passive mirror port and the full SEC-06 sensor inventory remain open.

A zone pair supports up to 64 signatures. A threshold counts 2 to 32 matching requests in a rolling interval of 1 to 300 simulated seconds per direction, signature, source and destination. The left endpoint is excluded. The simulated firewall holds at most 512 active counting keys and remembers the most recent 1024 client segments to suppress duplicate counts. Changes to the effective zone configuration reset these runtime records. Startup configuration retains the rules.

The grader sends a fresh request in an isolated simulation for each case. A blocked case requires a permission at the application stage, a logged signature denial, an operational server with an unchanged request count and no response. A review case needs a logged alert and a successful response with the original page content. The other controls require successful delivery without a sensor finding.

## SEC-06 application identification and URL filtering — 2026-12-18

The `def-application-policy` exercise extends the stateful boundary in `def-zones`. Two origins serve the same path and both use TCP port 80. A student must preserve published content, block a drafts subtree before a broader permission, distinguish a read from a change or management request, and keep the second host and a similarly named directory outside the permission. Five objectives cover those tasks.

In NFOS, create `application-policy NAME` and add `rule NUMBER permit|deny application TYPE host HOST path PATH`. A profile holds 128 rules numbered from 1 to 65535. The first matching number wins. Reusing a number replaces that rule and `no rule NUMBER` removes it. The last implicit decision is denial. Under the existing directed zone pair, attach `service-policy type application NAME` alongside the inspection policy. A stateless TCP pass cannot bypass an attached profile. Existing configurations without the attachment retain their behavior.

This classroom model evaluates bytes from the simulated client TCP segment. The HTTP codec reads the [request target and Host header](https://www.rfc-editor.org/rfc/rfc9112.html#section-3.2.1). An ordinary GET or HEAD is `web-read`. POST, PUT, PATCH and DELETE are `web-change`. A /restconf target or a YANG data media type takes precedence as `restconf`. This mapping is a fixture classifier. It cannot authenticate a server, infer application identity from encrypted payloads or inspect arbitrary streaming protocols.

Rules compare the lowercased host and case-sensitive path segments. A query is ignored. The filter deliberately accepts only simple paths and complete single requests of at most 8192 bytes. It denies unsupported, ambiguous, partial and combined messages. The application history omits bodies, raw headers and query strings. `show application-policy decisions` and the Processes tab display request decisions. Logged denials carry the profile and rule number into the packet drop record.

The `webRequest` grader sends a new simulated request in an isolated copy. It verifies source, destination, method, path, application and rule. A permission needs a complete HTTP 200 response, the expected text when supplied, and an increment of exactly one at the origin. A denial needs a logged drop at the specified firewall, an unchanged request count at a running server and no HTTP response. The live lab keeps its original traffic history.

## SEC-06 stateful transit inspection — 2026-12-16

`def-zones` adds four assessed objectives. Students assign the staff and service interfaces to zones, attach an ordered policy to their direction, preserve HTTP and echo replies, log the default denial and prove that a new connection from the server stops at the router. The [zone-based firewall design guide](https://www.cisco.com/c/dam/en/us/support/docs/security/ios-firewall/98628-zone-design-guide-01.pdf#page=8) describes the distinction between inspect, pass and drop, and the final default class.

NFOS applies the policy to forwarded IPv4 packets after inbound translation and egress selection. It commits session changes only after outbound translation and access-list permission. Two unassigned interfaces or two members of one zone retain ordinary forwarding. A missing pair, an incomplete binding or a pair without a policy blocks transit across the boundary. Traffic to the device itself, IPv6 and transit fragment reassembly are outside this exercise. Inter-zone fragments are dropped. A match on a service name uses transport and destination port. Content inspection, URL categories and inline prevention have separate requirements.

The per-device table holds at most 512 sessions. ICMP echo replies consume one outstanding sequence for that identifier. UDP uses reversed addresses and ports. TCP follows the handshake, reset and two-sided FIN exchange without modelling TCP sequence windows. The simulated idle limits are 10 seconds for echo, 30 for UDP, 15 for setup or closing and 300 for established TCP. A policy edit invalidates the table and a link outage removes affected rows. Runtime state is absent from startup configuration. The Processes tab shows active sessions and the most recent 48 decisions, with filters for a zone pair, replies and denials. A logged drop also generates a simulated device message.
