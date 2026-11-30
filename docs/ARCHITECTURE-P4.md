# P4: security simulation and courses

Implementation brief, 2026-11-24; implementation evidence updated 2026-11-30. **In progress; no completed P4 course or release is claimed.**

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

P4-A has passed its foundation checks. Topology 1.5 persists bounded endpoint and range checkpoints, assigned identities, scope acceptance and finite pending actions. Prior schema fieldsets and export bytes remain frozen. Endpoint and range work share the simulation scheduler, power lifecycle and input journal; invalid checkpoints are refused before replacing a world. The endpoint desktop runs real permission-checked shell commands, lists processes/files/services/activity, and exposes protection, allowlist and host firewall policy controls. Changing policy, disabling users, quarantine and service changes retain their audit records. The classroom server enforces the published learner identity and device leases; saved work is verified by replay.

The curriculum exposes Security Foundations as **in progress** with all twelve planned lessons and their twelve linked graded exercises. Forty stable objective records map every task, including a combined DAC/MAC/RBAC/ABAC access lab with model-specific grants and denials. The host-hardening exercise enables an application allowlist and endpoint protection, quarantines an authored inert indicator, and verifies that the approved service process and simulated listener remain. A new `endpoint(name)` helper makes endpoint snapshots available to the bounded, read-only lab expression grader; property access uses own data fields and shares the expression operation budget. This completes the authored foundations lesson inventory, not the SEC-01 endpoint feature unit, all other security course inventories, or any P4 release gate.

Verification on 2026-11-27: the Security Foundations acceptance file passes **13 cases**, covering lesson/lab/objective registration, unsolved/incorrect/solved case reports, all four endpoint access models, and service-preserving host hardening. The endpoint policy shell suite passes **5 cases** and engine TypeScript passes. The course remains in progress; its remaining P4 content, feature units, and release gates are still required.

Security Operations is now an **in-progress** course with four registered lessons: `soc-linux-processes`, `soc-windows-events`, `soc-session-reconstruction` and `soc-flow-baseline`. The first two exercises correlate scheduled fixture, parent/child process and containment records; remove the scheduled entry; stop the loader tree; and verify the portal remains available. Endpoint Shell exposes `spawn PARENT_PID FILE [ARGS]` on both simulated operating systems. It starts a child only under a running process owned by the selected endpoint principal; stopping its parent ends the child tree and records both events. The capture lessons use controlled HTTP fixtures and real simulated frames; the flow baseline checks both directions, tuple fields, counters and time boundaries from a bounded capture.

Verification on 2026-11-30: the Security Operations acceptance file passes **4 cases** for lesson/catalog/objective registration, Linux and Windows solved/unsolved/partial process triage, event ordering, service continuity, and a solved/unsolved/wrong-answer HTTP reconstruction lab. The endpoint policy and process-shell suite passes **7 cases**, including cross-platform parent/child authorization, termination and service restart. Engine TypeScript passes. Security Operations remains in progress and no P4 release gate is claimed.

The session-analysis work improves the existing NetScope TCP reconstruction contract. Each followed TCP conversation now reports internal missing sequence ranges as per-direction byte intervals. Follow stream splits displayed chunks at a gap and does not decode an HTTP message across missing bytes; the view explains that no internal gap cannot rule out data before the capture began or after it ended. The schema-validated `captureStream` assertion grades a bounded `http.get` against an isolated simulator clone's real capture. `soc-session-reconstruction` asks learners to enable `ip http server`, add the controlled `/incident` response, capture PC1 traffic, match the request and response body, and interpret completeness limits. This covers the capture/session inventory row.

The new `captureFlow` assertion drives the same isolated HTTP-client path and reads the actual capture-derived flow summaries. It requires a paired request/response TCP tuple, packet and captured-frame-byte thresholds, valid simulated-time boundaries, a bounded record set and no capture or flow-summary truncation. `soc-flow-baseline` uses it to compare the two directions at PC1 GigabitEthernet0. These are local NetScope summaries; they contain no payload and are not IPFIX exports. Exporter/template lifecycle, sampling, collector transport and retention remain SEC-07 work, as do IDS signatures, SIEM, cross-source correlation, evidence handling and the CyberOps capstone.

Verification on 2026-11-30: capture reassembly, CyberOps scenario, lab schema and checker registry pass **104 engine tests across four files**; optional-contract and curriculum checks pass **497 tests across two files**. NetScope's follow-stream UI suite passes **25 tests**. Engine and web TypeScript checks pass. These checks complete this session-analysis slice, not SEC-07, the CyberOps course or the P4 gate.

NetScope Statistics also presents directional, interface-scoped TCP/UDP/IP flow summaries derived from captured frames, with the available IP tuple, protocol number, packet count, captured frame bytes and first/last simulated time. The extra summary is capped at 10,000 unique flows per query and announces when the cap is reached. This supports local traffic-volume comparison without retaining payload in the summary. It is explicitly a capture-derived view, not a configured exporter or an IPFIX collector. Template negotiation, export transport, sampling, loss behavior and collector retention remain SEC-07 work.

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
