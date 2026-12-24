# P5: enterprise routing, services and CCNP courses

Implementation brief, 2026-11-24; implementation evidence updated 2026-11-26. **In progress; no P5 gate has passed.**

The authorized scope is `netforge-spec.md` section 2.4 and the P5 deferrals in the P3/P3C briefs. It includes the original roadmap's broader enterprise topics even when they exceed a particular exam blueprint. P3c, P3b and P4 remain dependencies for their protocol, classroom and security capabilities.

Deliver two original courses: **Enterprise core** (`encor`) and **Advanced routing and troubleshooting** (`enarsi`). Cisco identifies ENCOR 350-401 as the enterprise core and ENARSI 300-410 as an advanced routing/services concentration. External objective references must be versioned separately from stable NetForge lesson IDs. [ENCOR](https://www.cisco.com/site/us/en/learn/training-certifications/exams/encor.html), [ENARSI](https://www.cisco.com/site/us/en/learn/training-certifications/exams/enarsi.html).

## Implementation decisions

1. Extend the existing route arbiter and protocol daemons. Preserve ownership, deterministic ordering, route withdrawal and provenance. Redistribution consumes selected routes with source metadata; it never re-parses show output or directly edits another daemon's table.
2. Add a routing context key for VRFs to lookups, neighbors, adjacencies, sockets and route candidates. The default context preserves existing keys/serialization. Cross-context access requires an explicit leak rule. Equal prefixes in different VRFs must never collide.
3. Use one pure policy evaluator for prefix lists, AS-path filters, communities and route maps. Decisions contain ordered rule trails, matched fields, attribute changes and final action. The CLI, protocol runtime, tester, visualizer and grading adapter share this evaluator. Inbound and outbound policy changes schedule recomputation and withdrawal.
4. BGP has explicit Idle/Connect/Active/OpenSent/OpenConfirm/Established state, bounded transport/retry timers, negotiated address families, Adj-RIB-In/Loc-RIB/Adj-RIB-Out and message codecs. Best-path comparison is pure and returns each decisive comparison; recursive next-hop reachability is checked before offering a route. Versioned examples document supported attributes and simplifications.
5. Advanced OSPF stays on the shared SPF architecture. Area types, type-7 translation, summaries, virtual links, NBMA and authentication extend family adapters; OSPFv3 gains the approved authentication/address-family work and LSDB browser. Do not fork a second SPF implementation.
6. Advanced EIGRP extends the existing reliable transport and DUAL. Add external routes, seed metrics/tags, stub boundaries, summaries, feasible unequal-cost paths, named mode, wide metrics, authentication and IPv6 address families. Metric arithmetic stays deterministic and bounded; poisoned/unreachable values cannot overflow into preferred routes.
7. Multicast has membership state per group/source, outgoing-interface lists, RPF checks and shared/source trees. Prevent duplicate forwarding across trees and cancel prune/graft/join timers on teardown. RP selection and failure are observable rather than hidden shortcuts.
8. High availability, IP SLA, tracking, DMVPN and automation all use simulated time and journaled actions. EEM/controller jobs have explicit event, concurrency, step and rate limits. An automation loop cannot make the scheduler non-terminating.
9. Conceptual features remain interactive models: confederations, StackWise/VSS, NSF/GR, LISP, VXLAN/EVPN and SD-Access. They include scenario controls, animation, state explanation and assessed reasoning. They do not pretend to provide a hardware chassis or a complete production control plane.
10. Stage new registrations and capabilities. Preserve existing P1/P2/P3 replay and help floors. Validate schema migrations, import bounds and catalog activation independently. No implicit default or public API is added solely to simplify a new test.

## Feature delivery units

| Unit | Required implementation | Acceptance evidence |
|---|---|---|
| ENT-01 Policy and RIB | Prefix lists, ordered route maps, AS-path/community filters, tags, source-aware redistribution, seed metrics, distance, loop prevention and suboptimal-path examples | Equal prefixes and identities remain isolated; policy trail parity; denied/withdrawn routes disappear; tagged redistribution does not loop |
| ENT-02 Advanced OSPF | Stub/totally stubby/NSSA areas, type 7/translation, area ranges/summary-address, type-3 filters/distribute lists, virtual links, NBMA, SHA key chains, v3 auth/address families and v3 LSDB UI | Area boundary and translation cases, incompatible peers, key rollover, unreachable virtual link, dual-family SPF and summary withdrawal |
| ENT-03 Advanced EIGRP | Stub, summary routes, variance, external metrics/tags, named mode, wide metrics, filters/offsets, authentication and IPv6 | Feasibility and unequal sharing, query boundaries, SIA/recovery, overflow, bad keys, IPv6 neighbors and route lifecycle |
| ENT-04 BGP | eBGP/iBGP, IPv4/IPv6, peer groups, weight/local-pref/AS path/origin/MED/communities, best path, next-hop processing, route reflection, confederation concept | FSM and message tests, path-comparison matrix, policy refresh, reflection loop prevention, withdrawals and end-to-end reachability |
| ENT-05 Path control | PBR, IP SLA, tracked routes, VRF-lite and controlled leaks | Probe outcomes change selected paths; unreachable next-hop fallback; no cross-VRF traffic without a leak; restoration after recovery |
| ENT-06 Multicast | IGMPv2/v3, PIM dense/sparse, static RP, BSR, Auto-RP, shared/source trees and RPF visualization | Join/leave/expiry, source filters, RPF rejection, tree switch, RP loss and no duplicate delivery |
| ENT-07 Availability | HSRP/VRRP/GLBP full configuration, tracking/preemption, failover animation; StackWise/VSS and NSF/GR concepts | Single active ownership where required, GLBP sharing, failover/recovery timings, split-brain conditions and conceptual assessments |
| ENT-08 VPN/provider | DMVPN phases 1-3, NHRP, multipoint GRE and IPsec; MPLS label overlay/provider model; PPP multilink | Registration/shortcut/redirect, wrong key and MTU failures, path provenance, label push/swap/pop, bundle ordering/loss/teardown |
| ENT-09 Campus | L2/L3 boundary designs, MST scenarios, CAPWAP/FlexConnect, SD-Access/LISP/VXLAN/EVPN conceptual animation | Boundary/loop mistakes, local/central switching and controller outage, encapsulation path and tenant isolation assessments |
| ENT-10 Services | Hierarchical QoS, AutoQoS, WRED, hold-queue, broader traffic recognition, NAT64/DNS64 and NTP authentication | Rate/queue bounds, priority starvation protection, translated return path, DNS negative cases, authenticated time/replay rejection |
| ENT-11 Automation | NETCONF and XML RESTCONF, EEM applets, on-box Python/Guest Shell concept, controller mock API, configuration archive/replace and USB flash | RPC framing/errors/auth, shared data-model parity, event-loop bounds, idempotent jobs, atomic restore/rollback and persistent files |
| ENT-12 Troubleshooting | Conditional debug, packet path trace, before/after show diff, fault injection, health/scale scenarios | Specific fault evidence, trace filters preserve causality, restored positive/negative reachability, bounded grading and replay |

The P4 VPN and telemetry implementations are reused, not duplicated. If ENT-08 needs extra IPsec behavior, extend the same tunnel/SA ownership model. The provider label explorer and conceptual overlay models must state their supported depth in the catalog.

## Required lessons and exercises

Each row is a required original lesson and exercise, with full explanations, worked examples, diagnosis, guided practice and assessment. The table defines implementation coverage; it is not a claim that the content already exists. Split lessons that would exceed 45 minutes without dropping their outcomes. Exercises use stable IDs, explicit prerequisites and structured grading rather than expected CLI text. Conceptual exercises assess the learner's saved choices and explanations.

| Course / lesson key | Outcome | Exercise ID and evidence |
|---|---|---|
| Core / architecture | Choose campus and WAN failure domains | `encor-campus-design`: meet reachability, redundancy and isolation constraints |
| Core / virtualization | Separate routing and host contexts | `encor-vrf`: overlapping addresses with permitted and forbidden paths |
| Core / switching | Diagnose trunks, bundles and spanning-tree instances | `encor-campus-switching`: recover paths without introducing loops |
| Core / first-hop | Compare and configure gateway redundancy | `encor-first-hop`: HSRP/VRRP/GLBP failover and restoration |
| Core / availability | Explain chassis and graceful-restart behavior | `encor-availability-model`: select failure/recovery behavior and justify limits |
| Core / ospf-areas | Configure area types and summaries | `encor-ospf-areas`: correct route visibility and summary withdrawal |
| Core / ospfv3 | Operate authenticated dual-family routing | `encor-ospfv3`: adjacency, LSDB and forwarding checks |
| Core / eigrp | Configure named, authenticated EIGRP | `encor-eigrp`: dual-family neighbors and metric decisions |
| Core / bgp-peering | Establish and inspect external/internal BGP | `encor-bgp-peering`: reachable advertised prefixes and failed-peer diagnosis |
| Core / bgp-policy | Explain and control best-path selection | `encor-bgp-policy`: attribute changes with an ordered comparison trail |
| Core / policy-routing | Select paths by policy and tracked health | `encor-pbr`: probe-driven failover with normal-routing fallback |
| Core / multicast | Build group membership and distribution trees | `encor-multicast`: receivers, RP and RPF checks |
| Core / tunnels | Explain DMVPN phases and secure paths | `encor-dmvpn`: hub/spoke registration and traffic path observations |
| Core / provider | Trace labels through a provider | `encor-provider-labels`: correct push/swap/pop and service separation |
| Core / overlays | Trace tenant traffic through VXLAN/EVPN and LISP models | `encor-overlay-model`: mapping, encapsulation and isolation decisions |
| Core / fabric | Explain SD-Access roles and policy | `encor-fabric-model`: select control/data/policy paths and diagnose a failure |
| Core / wireless | Diagnose central/local wireless forwarding | `encor-wireless`: CAPWAP/FlexConnect with controller loss |
| Core / qos | Apply hierarchical scheduling and congestion avoidance | `encor-qos`: voice deadlines, bulk throughput and bounded queues |
| Core / translation | Operate IPv6 clients against IPv4 services | `encor-nat64`: DNS64 synthesis, NAT64 flow and return traffic |
| Core / assurance | Collect evidence with flow, logs and authenticated time | `encor-assurance`: correlate an incident without unsafe clock trust |
| Core / access-security | Combine AAA, control-plane and segmentation controls | `encor-security`: valid management access and denied unauthorized traffic |
| Core / data-models | Read and change state through NETCONF/RESTCONF | `encor-model-driven`: XML/JSON parity, valid edit and failed edit |
| Core / event-automation | React to events with bounded automation | `encor-eem`: idempotent recovery with recursion/rate limits |
| Core / controller | Use a controller's northbound inventory and intent API | `encor-controller`: deploy, observe partial failure and reconcile |
| Core / change-safety | Archive, compare and restore configurations | `encor-config-archive`: atomic replace and rollback with durable storage |
| Core / capstone | Build and validate a resilient enterprise | `encor-capstone`: combined design, operation and evidence rubric |
| Routing / rib | Diagnose selected, hidden and recursively resolved routes | `enarsi-rib`: correct route owner, distance, next hop and withdrawal |
| Routing / redistribution | Redistribute between protocols with seed metrics | `enarsi-redistribution`: all required routes and no feedback loop |
| Routing / tags | Use route tags and policy to prevent reinjection | `enarsi-loop-prevention`: detect and remove a multi-router feedback path |
| Routing / suboptimal | Explain and repair a valid but undesirable path | `enarsi-suboptimal`: policy repair with no lost alternate route |
| Routing / ospf-types | Diagnose stub/NSSA and external routing | `enarsi-ospf-nssa`: type-7 translation, default and border behavior |
| Routing / ospf-summaries | Diagnose filtering and summarization | `enarsi-ospf-summary`: correct coverage, discard and withdrawn component |
| Routing / ospf-transit | Operate virtual links and NBMA adjacencies | `enarsi-ospf-transit`: neighbor discovery, transit failure and recovery |
| Routing / ospf-auth | Troubleshoot authentication and key rollover | `enarsi-ospf-auth`: wrong-key refusal and safe rollover |
| Routing / eigrp-feasibility | Diagnose successors, feasibility and queries | `enarsi-eigrp-dual`: safe alternate paths and bounded query recovery |
| Routing / eigrp-policy | Combine stubs, summaries, offsets and variance | `enarsi-eigrp-policy`: limited query scope and feasible unequal paths |
| Routing / eigrp-v6 | Troubleshoot wide metrics and IPv6 routing | `enarsi-eigrp-v6`: arithmetic, identity, auth and reachability |
| Routing / bgp-state | Diagnose BGP sessions and next-hop reachability | `enarsi-bgp-state`: correct peer states and recursive paths |
| Routing / bgp-attributes | Troubleshoot policy and received advertisements | `enarsi-bgp-attributes`: exact permitted routes and intended best paths |
| Routing / bgp-reflection | Scale iBGP and prevent reflection loops | `enarsi-bgp-reflection`: originator/cluster processing and withdrawal |
| Routing / bgp-v6 | Diagnose address-family mismatches and IPv6 policy | `enarsi-bgp-v6`: negotiated family and end-to-end data plane |
| Routing / path-control | Troubleshoot PBR, IP SLA and tracking | `enarsi-track`: probe failure, delay, fallback and recovery |
| Routing / vpn | Diagnose DMVPN/IPsec and MTU problems | `enarsi-dmvpn`: all three phase paths, failed SA and packet sizing |
| Routing / vrf | Troubleshoot isolation and controlled route leaks | `enarsi-vrf`: separate overlapping prefixes and specific shared services |
| Routing / multicast | Diagnose membership, RP and reverse paths | `enarsi-multicast`: repair missing/duplicate delivery without bypassing RPF |
| Routing / services | Diagnose AAA, time, telemetry and forwarding queues | `enarsi-services`: service restoration with maintained controls |
| Routing / tools | Use conditional debug, trace and configuration diffs | `enarsi-evidence`: identify root cause with a reproducible diagnostic path |
| Routing / automation | Troubleshoot model-driven and event-driven changes | `enarsi-automation`: failed transaction, reconciliation and rollback |
| Routing / multilink | Diagnose a bundled serial path | `enarsi-multilink`: ordering, lost member, MTU and restored service |
| Routing / capstone | Repair a faulted enterprise under assessment constraints | `enarsi-capstone`: seeded faults, positive/negative traffic and evidence rubric |

Every protocol lab must reject at least one plausible wrong answer that preserves superficial connectivity. Examples include excessive route leaks, blanket permit policies, suppressed authentication, wrong metrics hidden by a static route and permanent failover that never restores the intended primary path. Troubleshooting grades state and behavior, while diagnostic-path telemetry is explanatory unless a task explicitly requires evidence.

## Delivery gates

- P5-A: policy/RIB/VRF contracts, pure evaluators, validated schemas and migration; preserve old route digests.
- P5-B: advanced IGP and BGP runtime, packet codecs, CLI, policy testers and provenance; staged positive/negative acceptance.
- P5-C: multicast, availability, VPN/provider, services and automation; bounded failure/recovery tests.
- P5-D: all operational and conceptual interfaces, visualizer export, conditional diagnostics and accessibility.
- P5-E: both courses fully authored; external blueprint mapping verified against official topics at the pinned version; every lab solved/unsolved/wrong-answer/replay proof; all P3/P4 deferred objective references reconciled.
- P5-F: six checks, slow/gate, 50-router protocol scale scenarios, resource bounds, platform submissions/gradebook, built-browser walkthrough and release audit.

## Current implementation evidence

### ENT-10 and ENT-12 evening support desk — 2026-12-24

`enarsi-services` starts with working IP reachability across a 128 kb/s serial link. The new router has the wrong RADIUS client value. A retired local account can still log in when the directory does not reply. The grader checks the accepted operator session, start and stop accounting, and an explicit rejection from the reachable directory. Removing trust in key 17 must stop clock selection while the branch continues to forward packets.

R2 loads `ipfix collector` on UDP 4739 at startup. An HTTP request and its reply produce sampled records in domain 5311. A clock with verified time adds two timestamp fields (template 268). Without a selected clock the original template 260 still works. Grading matches the two directions by address, port and exporter, checks the sample interval, and validates timestamp order when present.

The original queue drops 47 of 499 call packets in the ten-second test. The repaired policy delivers voice within 100 ms with no drops while bulk traffic continues. Removing the serial output policy costs 25 points. Removing the return monitor or time trust independently costs 20 points each. A bad directory key costs 35 points. These are outcomes for the fixed seed and traffic pattern in the exercise.

### ENT-09 branch wireless — 2026-12-18

`encor-wireless` puts two personal WPA2 profiles on a dual-band lightweight AP. The learner configures an 802.1Q trunk and selects the forwarding mode per WLAN. The distinction between controller-connected and standalone local service follows the [Cisco FlexConnect branch deployment guide](https://www.cisco.com/c/en/us/td/docs/wireless/controller/9800/technical-reference/cat-9800-flexconnect-branch-deployment-guide-og.pdf) and [Cisco guidance on local authentication](https://www.cisco.com/c/en/us/support/docs/wireless/wireless-lan-controller-software/226597-configure-local-authentication-on.html).

The AP uses its existing untagged management interface and tags locally switched traffic for the controller interface VLAN. It reports stations on both WLANs. Only centrally switched data uses the CAPWAP tunnel. The AP overview lists the actual assignments on each radio. The lab uses a wired ICMP responder to represent a printer.

The five checks cover trunk membership and join, local forwarding, tunneled forwarding, standalone reachability and recovery. A `path` assertion can require CAPWAP at a receiver. Isolated checks bring down the switch port toward the controller, advance 135 simulated seconds for loss detection and allow 90 seconds after restoration. Both recovered paths are traced. Switching both WLANs locally loses the central, standalone and recovery tasks.

The teaching model serves the lowest eligible WLAN on each radio. It retains active local profiles in RAM while searching, reconciles changed or deleted profiles on rejoin and clears them on a cold boot. The `flexconnect local-switching` configuration line and compact profile and rejoin messages are NetForge conventions. The lab does not model a vendor policy tag hierarchy, full DTLS, remote AAA fallback, roaming or multiple simultaneous SSIDs on one radio.

### ENT-09 overlay and campus fabric models — 2026-12-18

`encor-overlay-model` follows a known unicast frame at two sites with overlapping tenant addresses. A type 2 EVPN MAC/IP route supplies a remote VTEP. The attachment selects the local bridge domain. The VXLAN header carries its VNI and the underlay routes the outer packet. The receiving VTEP discards an unbound VNI even when another tenant has the same MAC and IP. The exercise uses globally assigned VNIs and the default VXLAN destination port. See [RFC 8365](https://www.rfc-editor.org/rfc/rfc8365.html) and [RFC 7348 §5](https://www.rfc-editor.org/rfc/rfc7348.html#section-5).

Two native LISP cases distinguish a stale cache entry after mobility from a missing route to the correct locator. The first can reach the old site. The second stops in transit. The packet model uses [RFC 9300](https://www.rfc-editor.org/rfc/rfc9300.html) for the data header and [RFC 9301](https://www.rfc-editor.org/rfc/rfc9301.html) for registration and lookup.

`encor-fabric-model` uses the [Cisco SD-Access design guide](https://www.cisco.com/c/en/us/td/docs/solutions/CVD/Campus/cisco-sda-design-guide.html) and [segmentation guide](https://community.cisco.com/t5/networking-knowledge-base/sd-access-segmentation-design-guide/ta-p/4935734). A destination edge registers a host. The ingress learns a locator and carries the packet in VXLAN with a routed VNI and source group tag. Policy is checked against the local destination group at the receiving edge. A separate case follows a known external prefix through the border and stops at native IP handoff. An empty cache with no registration or fallback fails before encapsulation.

Each model uses supplied route and policy tables for one packet at a time. There are no BGP sessions, flooding, LISP timers, controller provisioning or live identity service calls in these labs. Five independent changes per model expose a reference path, an animated changed path, keyboard step selection, packet fields and a narrated outcome. With reduced motion, a change starts paused. The PLANNING workstation records separate reports for each lab. Grading recomputes the selected observation, checks its operation and value, and requires a matching explanation. A stale save is refused. Editing the report file invalidates its credit. The export includes both paths for each saved decision.

Run `node apps/web/test/browser/encor-overlay.mjs` against a production build for the complete browser walkthrough. The engine checks cover the two successful paths, segment isolation, motion with a stale locator, transport loss, warm and cold caches, a denied group, external handoff, invalid answers, replay and topology reload. Wireless and other ENT-09 work remains open.

### P5-E classroom grading checks — 2026-12-18

The school verification script requires an explicit wrong-answer case for each CCNP lab. The script starts with an untouched lab, enters the solution, then changes a decision or part of the configuration. It checks the exact list of tasks that should lose credit and requires partial credit. Each submission runs through a disposable grader that replays the journal and returns a score for every task.

Thirteen additional wrong-answer walkthroughs passed. The six Enterprise Core cases exercise the physical gateway, a tracking decrement that leaves the wrong router active, source-only link hashing, backup root priority, a pruned VLAN and missing uplink tracking. The seven Advanced Routing and Services cases change a DUAL metric, reduce variance below the required threshold, omit stub summary advertisements, move the preferred aggregate path, disable unequal-cost forwarding, bypass recursive resolution and apply an offset to unrelated routes.

These are checks of the published exercises. The outstanding inventory, blueprint mapping and broader feature and release gates still apply.

### ENT-08 provider forwarding model — 2026-12-18

`encor-provider-labels` is a conceptual data-plane lab. A simulated workstation called PLANNING records the decisions. Each experiment starts with two 500-byte IP datagrams for 10.70.0.7. Amber and Teal have separate routing tables for the same prefix. PE-W selects a VPN label from the ingress customer's route and pushes a transport label on top. P1 swaps the outer label. P2 either removes that label at the request of PE-E or swaps it for an ordinary transport label that PE-E must process. PE-E uses the VPN label to select the customer VRF, then delivers plain IP. See [RFC 4364 §5](https://www.rfc-editor.org/rfc/rfc4364.html#section-5) and [RFC 3031 §3.16](https://www.rfc-editor.org/rfc/rfc3031.html#section-3.16).

The explorer lists the top label first. Each operation reads the previous output. A stack of two labels adds eight bytes, a single label adds four and a discard has no output. These lengths exclude link framing. [RFC 3032 §2.1](https://www.rfc-editor.org/rfc/rfc3032.html#section-2.1) describes the label stack encoding. The lesson supplies the bindings, including a changed downstream value, a missing P1 entry and a stale VPN label. It does not run label distribution, MP-BGP, a general VRF forwarding engine, or encryption.

The six tasks assess ingress, transit, tunnel exit, delivery, and two distinct failed lookups. The two paths can have different lengths. When only one path continues, the explorer holds the other at its final operation and disables grading that step. A student selects a common operation, enters the outgoing labels for A or the IP or DROP result, and selects a reason. All three must agree with the observed pair. Selecting a correct result at the wrong router earns no credit for that case.

The report stores both observed operations and a revision digest. A save requires a previous run of that case, the current revision and the assigned user. The simulator reconstructs the observations from the case and selected step. Replacing the file from the workstation invalidates its grading evidence. Export includes both complete paths and the student's explanation. The reference walkthrough is stored in the test fixtures. The isolated school grader checks the solution and a second submission where the student incorrectly removes the VPN label at P2.

### Management security and local delivery — 2026-12-18

In `encor-security`, EDGE uses the simulated RADIUS server on AUTH for SSH login, privilege assignment and session accounting. The two permitted VTY sources have different recovery duties. DESK resumes service after the quiet interval. RESERVE can still authenticate during that interval. GUEST and PORTAL must be refused even with the correct account. An inbound extended access list protects AUTH while preserving the service at PORTAL.

The router uses a shared input policy across receiving interfaces and both IP families. The [control plane policing guide](https://www.cisco.com/c/en/us/td/docs/routers/ios/config/17-x/qos/b-quality-of-service/m_qos-plcshp-ctrl-pln-plc-0.html) describes the role of this attachment. NetForge applies the policy to received IP datagrams selected for local delivery after reassembly. Forwarded traffic and locally generated self-delivery skip this step. The byte count includes the IP header and excludes link framing. The input action uses the existing class maps, access lists, marking logic and single-rate token buckets. Protocol and access-group classification follow the simulator's existing IPv4 matcher. Default and DSCP classes can also select IPv6. The simulator represents packet decisions and does not estimate processor utilization.

Enter `control-plane` and attach `service-policy input NAME`. Queueing is an output-interface function and is refused here. Use `show policy-map control-plane input` or the Processes tab for matches, bytes, conforming and exceeding packets, marks and drops. Excess and dropped counts can differ when the configured excess action transmits. A change to the compiled policy resets its counters. The inspector can compare a new sample with a baseline and export both the totals and the change. It rejects a comparison across a policy replacement or decreasing counters.

In this lab, STATUS selects UDP destination port 17052. At 8,000 bits per second a full 1,500-byte bucket can admit three 500-byte packets immediately. At 20 packets per second, ten arrivals span 450 milliseconds. The extra 450 bytes cannot fund a fourth packet. The grader verifies three admissions, seven excess drops, a slower stream with no drops and an unmetered adjacent port. A separate ten-packet burst crosses the router to PORTAL. For counted flows the grader uses the sender's emitted count as well as the receiver's sequence gaps. This catches a lost tail, including the final packet.

The isolated login check uses disposable training values and a fresh copy of the network. It checks a successful primary session, the configured rejection threshold, an actual quiet-mode refusal, a successful recovery session and the return of the primary desk. The [login guard notes](ARCHITECTURE-P4.md#sec-04-remote-login-guard--2026-12-18) describe the clock and access list semantics.

### ENT-07 availability comparison — 2026-12-18

In `encor-availability-model`, students compare five pairs of timelines from second 0 through 14. The model shows service delivery separately from control ownership. An access cable can lose power with the [failed stack member](https://www.cisco.com/c/en/us/support/docs/switches/catalyst-9300-series-switches/217684-verify-and-troubleshoot-stackwise-on-cat.html) even when a standby takes control. The second comparison shows a partition, duplicate ownership and [independent dual-active detection and recovery](https://www.cisco.com/c/en/us/td/docs/solutions/Enterprise/Campus/VSS30dg/campusVSS_DG/VSS-dg_ch4.html). The assumed election, isolation and repair times are illustrative.

The routing cases separate a retained forwarding table from help offered by an adjacent router. They assume a planned OSPF restart, an eligible helper and strict handling of a topology change that affects the route. A six-second grace interval illustrates both successful recovery and expiry. The [helper rules in RFC 3623](https://www.rfc-editor.org/rfc/rfc3623.html#section-3) inform these scenarios. The exercise models a single service path and does not send protocol packets or estimate equipment downtime.

The Availability tool plays or steps through two views of the same model second. The student runs a comparison, selects an outcome and reason, and saves both observations for a chosen second. Each case contributes 20 points only if the three selections together support the conclusion. The PLANNING workstation records each comparison and decision in the simulation journal. The export contains the verified report and both timelines for each saved case. A raw file edit invalidates the grade until the student saves a new decision in the model. The reference walkthrough, invalid timing, file edits, stale saves and journal reconstruction have automated checks.

This covers the conceptual part of ENT-07. Additional gateway protocols, failure behavior and the P5 release gates remain open.

### Earlier routing and switching evidence

The fifth Advanced Routing and Services exercise, `enarsi-rib`, uses an Ethernet circuit, a serial standby and a remote router loopback. The new NFOS command `show ip route ADDRESS` uses the simulator’s longest-prefix lookup and outgoing-interface resolver. Assessment checks the route source, logical next hop and administrative distance, sends traffic in both directions, then repeats the checks with one or both circuits unavailable. A working direct static shortcut earns partial credit. The lab’s recursive lookup and withdrawal follow the behavior described in [Cisco’s static route overview](https://www.cisco.com/c/en/us/td/docs/iosxr/cisco8000/routing/configuration-guide/routing-config-cisco8000/implementing-static-routes-wrapper/static-route-functional-overview.html).

The in-progress **Enterprise core** course has four registered lessons and labs. `encor-first-hop` reuses the existing HSRP simulator with original theory and four objective records mapped to group membership, preferred active router, virtual gateway selection and failover reachability. `encor-campus-etherchannel` and `encor-campus-stp` adapt the existing LACP and per-VLAN root-placement simulators into original lessons with eight task-mapped objective records. `encor-hsrp-interface-tracking` adds global line-protocol objects, per-group priority decrements, a live `show track` view, and an assessed uplink-failure/service-continuity lab with restoration and wrong-decrement checks; its objective is task mapped. These slices assess HSRP tracking and preemption, member consistency, a logical trunk, member failure, per-VLAN root selection, blocked paths and backup roots. The existing labs do not cover every planned campus switching design outcome. Gateway redundancy fidelity remains HSRP only: VRRP, GLBP and load sharing remain undelivered.

The in-progress **Advanced routing and services** course has three ENARSI EIGRP lessons: `enarsi-eigrp-variance`, `enarsi-eigrp-stub` and `enarsi-eigrp-summary`. The variance lab measures 3328 and 28672, requires the minimum multiplier 9, rejects 8 as insufficient, checks two installed paths and service reachability, and verifies that variance 128 cannot admit a path whose reported distance fails feasibility. The stub lab checks default connected/summary flags, peer status, connected-only route advertisement, query-boundary behavior and route withdrawal. The summary lab configures matching interface summaries on both core uplinks, checks aggregate advertisement and component suppression, verifies the local discard route and more-specific connected routes, tests both hosts, and rejects a too-narrow summary. All three lessons have stable task-mapped objectives. DUAL excludes stub peers from active query scopes and adapts if a live peer changes that capability. Manual IPv4 summaries use the minimum finite component metric, suppress covered advertisements on the configured interface, and install a local discard route while a more-specific component exists; the local discard distance defaults to 5. Static and redistributed stub origins, external metrics/tags, named mode, wide metrics, route policy, authentication, IPv6 and leak maps remain pending. These are partial ENT-03 slices, not completion of the unit.

Focused evidence (2026-11-27): the EIGRP stub/variance/summary/DUAL/CLI/codec/config/help suite passes **93 tests across eight files**, including solved/unsolved/wrong-mask grading, summary add/remove, connected-component withdrawal, and the existing stub and variance regressions. A dynamic reapplication case exposed that queries could restore more-specific routes the summary had suppressed; update, query, reply and SIA paths now apply the same per-neighbor summary boundary, including the locally originated aggregate. Engine and web TypeScript checks pass. This EIGRP work remains local and does not pass P5-B or any P5 release gate.

No P5 release gate is claimed. The remaining ENCOR inventory, most ENARSI lessons, and all other P5 feature units remain pending.

No P5 gate is currently passed. Course availability and completion language change only with the recorded exit evidence. The complete roadmap is fulfilled only after the platform, P4 and P5 gates as well as P3c are complete.

### ENCOR campus architecture and switching — 2026-12-16

The `encor-campus-design` exercise combines a layer-two training network with a redundant routed service path. The grader checks that both training clients can reach each other while staff and service destinations stay isolated. Staff traffic must work through either router. The primary gateway must also relinquish the client group after losing just its own service link. The two shared switches are explicit residual failure domains.

The `encor-campus-switching` exercise uses a triangular topology with an LACP trunk between the distribution switches. A member mismatch and an incorrectly pruned VLAN are independent faults. The assessment checks the logical port, both ends of the channel, the permitted VLANs and root and alternate roles at the access switch. It verifies a surviving physical member after one second and forwarding across both access uplinks after loss of the complete channel. These are per-VLAN spanning-tree cases. MST, controller behavior and the remaining campus features still require implementation and release verification.

Both labs have reference solutions, eight new task-mapped objectives in total, negative cases, replay tests and a console walkthrough in `apps/web/test/browser/encor-campus.mjs`.

### ENARSI DUAL troubleshooting exercise

`enarsi-eigrp-dual` starts with four configured routers. The primary path works, a passive interface prevents the alternate adjacency and an incorrect delay invalidates a feasible successor. After repair, R3 reports 3072 for two prefixes. R1’s feasible distances of 3328 and 3072 lead to immediate promotion for the branch LAN and a query for the transit network. Checks include the pre-failure feasibility classifications and forwarding after removing the primary circuit. Three task-mapped objectives bring the ENARSI inventory to four EIGRP lessons and twelve objectives.

### ENARSI metric policy and retesting — 2026-12-16

Classic IPv4 EIGRP now reads numbered or named standard ACLs, all-networks selection with 0, inbound or outbound increments and an optional interface. Among matching rules, the interface rule has priority. A denied network retains its original metric in the absence of another match. The syntax follows the [EIGRP offset-list command reference](https://www.cisco.com/c/en/us/td/docs/ios/iproute_eigrp/command/reference/ire_book/ire_i1.html). The simulator adds the offset to the scaled delay and preserves fractional units in the existing route TLV. Old vectors retain their original representation. Incoming policy changes reevaluate stored reports. Outgoing policy and ACL edits refresh the peer advertisements. A poisoned route stays unreachable.

The `enarsi-eigrp-policy` lab combines a branch stub, interface summaries, a scoped inbound adjustment and variance. A 128-point increment leaves the alternate report at 3200, below the primary distance of 3328. The alternate costs 28800 and needs a multiplier of nine. A 256-point adjustment fails feasibility even with the highest multiplier. The checker removes each core circuit independently.

The `enarsi-suboptimal` lab starts with two working services sharing the wrong circuit preference. Learners narrow the outbound rules to put each service on its intended circuit. The checker measures both alternatives, unchanged transit metrics and forwarding after each failure. A broad rule can retain service but loses credit for policy scope.

Enterprise Core has 26 task-mapped objectives. Advanced Routing and Services has 22 across seven labs. These additions cover four of the 24 named routing exercises. Named EIGRP, wide metrics, authentication, external routes and IPv6 remain open alongside the other enterprise feature units and P5 gates.

### ENARSI OSPF area summaries and prefix policy — 2026-12-16

`enarsi-ospf-summary` adds five graded objectives to Advanced Routing and Services, bringing the total to 27 across eight labs. A source filter on area 10 must leave both access networks reachable through one /22 and withhold a separate management network. The grader removes the filter in a fresh copy and expects the management route and connectivity to return. Two separate access failures exercise the maximum component metric. Losing both access links must withdraw the summary and the local discard while retaining the serial network.

The IPv4 prefix list evaluator records the examined sequences and first decision. The interactive tester and the OSPFv2 process use the same evaluator. An outbound filter examines component routes before aggregation. An inbound filter sees the resulting type 3 prefixes. An unconfigured list denies every route selected for filtering. A range stays active while it covers an intra-area route, including when its advertisement is suppressed. Inter-area routes do not activate ranges. The implementation follows [OSPFv2 summary origination](https://www.rfc-editor.org/rfc/rfc2328.html#section-12.4.3), [discard entries](https://www.rfc-editor.org/rfc/rfc2328.html#section-11.1) and [Cisco's type 3 filtering command](https://www.cisco.com/c/en/us/td/docs/ios-xml/ios/iproute_ospf/command/iro-cr-book.pdf#page=16).

This work covers part of ENT-01 and ENT-02. Other policy families, area types, ASBR aggregation, virtual links, NBMA, extended authentication and OSPFv3 work are still pending.

### Enterprise Core stub areas — 2026-12-16

`encor-ospf-areas` is the seventh Enterprise Core exercise. It adds four task-mapped objectives for a total of 30. A library on the backbone serves two floors in area 20. Each side of the serial link must agree on the external capability bit. A mismatch drops that adjacency. The TCP/IP hosts, link costs and backbone adjacency remain unchanged.

The shared engine applies configured area options to hellos and database descriptions. OSPFv2 keeps type 4 and 5 LSAs out of stub areas during synchronization, requests, updates, flooding and route computation. The area synchronization grader compares only the permitted database. A border router still receives the AS-scoped external advertisement on its normal area. It supplies a type 3 default to the stub area with a configurable cost. `no-summary` on the ABR suppresses the other summaries in that direction. See [RFC 2328 section 3.6](https://www.rfc-editor.org/rfc/rfc2328.html#section-3.6) and the [Cisco area stub command](https://www.cisco.com/c/en/us/td/docs/ios-xml/ios/iproute_ospf/command/iro-cr-book.pdf#page=30).

The lab checks both the inbound default at cost 15 and the /23 return path at cost 11. Reverting just `no-summary` in a separate copy must restore the library’s specific route. Removing the upper floor changes the return cost to 7, then losing both floors withdraws the aggregate while the exit remains. Remaining ENT-02 work includes NSSA translation, ASBR aggregation, distribute lists, virtual links, NBMA, extended authentication and OSPFv3 work.

### ENT-02 OSPFv2 authentication and key rollover — 2026-12-16

The ENARSI lab `enarsi-ospf-auth` uses a named key chain on each transit interface. NetForge implements HMAC-SHA-1, SHA-256, SHA-384 and SHA-512 with the type 2 header, key preparation and authentication trailer described in [RFC 5709 §3.3](https://www.rfc-editor.org/rfc/rfc5709.html#section-3.3). The CLI follows the key chain workflow in [Cisco’s OSPFv2 cryptographic authentication guide](https://www.cisco.com/c/en/us/td/docs/routers/ios-xe/ip-routing/b-ip-routing/m_iro-ospfv2-crypto-authen.pdf). Existing manual MD5 and simple authentication remain separate interface choices.

NetForge evaluates each configured send and accept interval against the device clock. Starts are inclusive and ends exclusive. With multiple active senders, the most recently activated key wins and a tie favors the higher ID. Incomplete keys are ineligible. The receiver checks the packet ID against its own accepted keys. A missing chain or no eligible signer stops transmission. The sequence check continues to use simulation time across calendar changes. This implementation does not model persistent sequence numbers across separate worlds.

The lab tests the working adjacency and routes in the live simulation. Each scheduled test changes only the clocks of grading copies. Checks span the period before the change, both directions of clock skew, retirement and a mismatched signing string after retirement. The independent continuity test advances the original pair through the actual transition and compares both neighbors’ Full timestamps. The packet tests recompute all four digests with Node’s crypto library.

### ENT-02 OSPFv2 NSSA translation — 2026-12-16

The lab `enarsi-ospf-nssa` starts with incompatible area settings on R1 and R2. Learners diagnose the N bit mismatch, export a partner route, preserve its forwarding address across the border and originate an area-local return default. On R1 the route specifies the handoff interface and next hop. A recursive next hop alone could resolve through the new default after loss of the handoff. The exercise checks route loss on separate copies after a cable cut and deletion of the configured route.

NetForge redistributes installed, non-default static routes. It uses the classful network length unless `subnets` is present. The simulator retains the metric, metric type, forwarding address and tag on eligible translations. Type 1 path costs include the internal path and type 2 uses it to break ties. The CLI, routing table, database view and port inspector distinguish the local advertisement, the translation and the border router's current role. The database view excludes AS externals when comparing routers inside restricted areas.

A border router considers other translators reachable in both area 0 and the NSSA. A forced translator advertises the Nt bit. An elected translator displaced by a higher ID or a forced translator continues for 40 seconds of simulation time before withdrawing its copy. The handover test advances the clock across this interval and later removes the active border path. A cleared P bit keeps an advertisement local. The `suppress-fa` option clears the forwarding address on the translated copy. See [RFC 3101 §§2–3](https://www.rfc-editor.org/rfc/rfc3101.html#section-3.1), the [OSPFv2 NSSA guide](https://www.cisco.com/c/en/us/td/docs/switches/lan/c9000/lyr3-fwd/ospf/ospf-configuration-guide/ospfv2-nssa.html) and the [OSPF configuration guide](https://www.cisco.com/c/en/us/td/docs/routers/ios/config/17-x/ip-routing/b-ip-routing/m_iro-cfg-0.html).

This covers the static source and individual prefix translations. Broader redistribution, ASBR aggregation, distribute lists, virtual links, NBMA and additional OSPFv3 work remain open.

### ENT-05 Monitored IPv4 policy routing — 2026-12-16

Enterprise Core now has eight labs and 34 task-mapped objectives. Advanced Routing and Services has eleven labs and 42 objectives. Both new exercises use a service desk, a second client, two uplinks, a remote hub and separate addresses for the portal and records service. A dedicated /32 keeps the monitor on the faster circuit when the applications change paths.

- `encor-pbr` steers only the desk’s portal traffic. The other client and the records service use ordinary forwarding. A remote outage leaves the local link up, so monitoring the local interface alone loses the failover task.
- `enarsi-track` starts with a probe of the near router, a permanent preferred static route and an interface-dependent policy. A single tracked operation should control the primary records route and the portal policy. Tests check both paths in steady state, during a sustained outage, during the recovery delay and after publication of the new state. Each recovery check shuts the remote interface, waits, restores it and advances the same disposable simulation by the configured `afterRestoreMs` interval before tracing a packet. This preserves the delay timer and leaves the learner’s clock and counters untouched.

The simulator uses IPv4 [ICMP echo operations](https://www.cisco.com/c/en/us/td/docs/routers/ios-xe/ip-addressing/ip-addressing/m_sla_icmp_echo.html). Up to 64 operations per router share the ICMP daemon with interactive pings. The probe uses a configured interface or address, or the selected route’s source. A schedule starts now or after a relative delay in hours, minutes and seconds. It runs for 1 to 604800 simulated seconds or indefinitely. Frequency and scheduling use seconds. Timeout and threshold use milliseconds. Replacing or deleting the operation cancels its outstanding request and timers. A reply must match the active request and target.

For [object tracking](https://www.cisco.com/c/en/us/td/docs/routers/ios-xe/ip-addressing/ip-addressing/m_iap-eot-xe.html), a slow reply counts as reachable but fails the stricter state test. A change can wait up to 180 seconds in each direction. Repeated samples preserve the deadline. A reversal before the deadline cancels publication. Tracked statics, HSRP priority and policy routing consume the published state.

The [policy routing](https://www.cisco.com/c/en/us/td/docs/routers/ios-xe/ip-routing/b-ip-routing/m_iri-pbr-mult-track-0.html) evaluator walks route-map sequences in order for forwarded IPv4 packets. ACL permits select a clause. A matching deny, absent policy or exhausted set of directly attached next hops returns the packet to ordinary routing. Locally originated probes bypass this policy. The Processes tab and `show ip policy test` use the same evaluator without sending packets or incrementing counters. In the inspector, the last packet retains its original decision alongside a preview with the current tracking state.

This covers the ICMP echo and ingress packet policy subset. VRFs, route leaking, additional route-map uses such as redistribution and the remaining ENT-01 and ENT-05 work still need separate acceptance tests.

### ENT-10 authenticated time and flow correlation — 2026-12-16

Enterprise Core now has nine lesson labs and 39 task-mapped objectives. In `encor-assurance`, EDGE uses CLOCK for time and sends it unsampled IPFIX records in observation domain 524. LOG receives the permit message and offers an unsigned clock. The learner generates 12 packets on DESK, finds the corresponding flow on CLOCK and compares the sender timestamp with the first logged permit. The two receivers have independent clocks.

The model implements a subset of the [IOS XE time commands](https://www.cisco.com/c/en/us/td/docs/routers/ios/config/17-x/syst-mgmt/b-system-management.pdf#page=76). Associate the server with a key, define the same key on both peers and trust its ID on both. A keyed association always verifies its packets. Global `ntp authenticate` also precludes an unsigned fallback. Existing unkeyed configurations keep their original behavior. The Processes tab and `show ntp authentication` expose identifiers, algorithms and decisions without key material. The simulated running configuration can include recoverable secrets. Use disposable classroom values only.

The 48-byte NTPv4 header carries the [exchange timestamps](https://www.rfc-editor.org/rfc/rfc5905.html#section-8). A signed packet adds a four-byte key ID and a 16-byte tag. [RFC 8573](https://www.rfc-editor.org/rfc/rfc8573.html#section-3) defines the AES-128 CMAC used here. A legacy keyed MD5 mode supports comparison exercises. Each daemon retains up to 512 recent exchange identifiers, checks a reply against the outstanding request and rejects repeated signed requests or replies. Removing local trust or changing the associated key withdraws the selected source. Missing replies eventually clear the reach register. A valid tag alone cannot establish clock accuracy. NTS and extension fields are outside this exercise.

The exporter adds [IANA fields 152 and 153](https://www.iana.org/assignments/ipfix/ipfix.xhtml) as [eight-byte millisecond values](https://www.rfc-editor.org/rfc/rfc7011.html#section-6.1.8) only when the current verified clock covers the first packet through export. A late clock correction cannot date an earlier flow. The comparison in Processes lists up to 64 recent timed flows. It checks the exporter, both transport endpoints, protocol and sender timestamp against retained permits. The receiver timestamp is displayed separately. Matching a log with a flow does not authenticate either transport.

The grade requires 1,920 IP bytes, a 1,100 ms duration within one millisecond, the matching first-packet permit and complete delivery on LOG. An isolated grading copy revokes trust in key 17, adds the unsigned backup and tests connectivity. Disabling global enforcement loses 20 points. A stale permit or a clock change during the burst loses the 25 correlation points. Other ENT-10 work, including queue behavior and NAT64/DNS64, remains open.

### ENT-11 Configuration recovery and USB storage — 2026-12-16

Enterprise Core has ten lesson labs and 44 task-mapped objectives. In `encor-config-archive`, two stale routes on EDGE break dispatch access and expose payroll. Merging a saved configuration leaves the extra routes in place. Students archive the baseline, identify the removals, rehearse a rollback, repeat the replacement and save the confirmed result. The grader tests each destination on the running router and after an isolated restart.

The simulator supports a subset of the [IOS XE configuration replacement workflow](https://www.cisco.com/c/en/us/td/docs/switches/lan/c9000/mgmt/config-replace/configuration-replace.html). In `archive` mode, choose a path such as `usbflash0:edge`, set `maximum` from 1 to 14 (default 10) and optionally enable `write-memory`. The first manual `archive config` writes `edge-1` when the name is free. The next copy skips occupied names. Rotation checks the archive marker and verifies the new write before deleting old versions. An unrelated file with the same numeric suffix is left alone.

Use `show archive config differences running-config flash:approved.cfg` to inspect the proposed changes. The Config tab shows the current versions, startup agreement, pending deadline and removal and addition filters. It displays up to 128 changes with recognized secret tokens masked. The last 32 recovery events and the comparison are transient.

Replacement requires a complete configuration with a hostname and final `end`, at most 4,096 lines. The engine validates the commands and rehearses both directions on a disconnected copy with the same modules. It applies the tested changes to the live device through its configuration handlers. Use `configure replace flash:approved.cfg force time 2` for a two-minute trial. Omitting `force` prompts before proceeding. A timer of 1 to 120 simulated minutes can be restarted. Use `configure confirm` to keep the running state or `configure revert now` to restore the previous one. Run to idle can reach the deadline and automatically revert. Saving to startup is a separate step.

Storage-equipped NFOS devices expose a fixed 16 MiB `usbflash0:` volume separate from internal flash. It supports flat filenames, directory listings, copying, TFTP transfers, MD5 verification and deletion. Image files count at their nominal size. The shared per-device limit is 256 files, each up to 1,048,576 characters. USB boot and hot-plug events are outside the model.

USB files and pending rollbacks require project schema 1.5. A saved project preserves the pre-change configuration and remaining timer, which resumes after the project boots. Cycling power on the device clears the pending operation and uses its ordinary startup path. Archive files, project files and rollback data can contain readable credentials. Limit access to these files and use disposable classroom values.

Controller integration, NETCONF/XML, RESTCONF and EEM remain open in ENT-11.

### ENT-12 Conditional packet tracing and diagnosis — 2026-12-16

Advanced Routing and Services now has twelve lesson labs and 47 task-mapped objectives. In `enarsi-evidence`, a scheduled configuration change at 50 simulated seconds removes the route to the orders subnet and saves a route to the private records subnet. Students capture the failed request, compare the live route and approved configuration, repair the destination prefix and prove that the same request now takes the intended uplink. Grading probes both replicas and the private address in disposable copies, including a separate restart. Grading traffic cannot create evidence in the original simulation.

The simulator adapts the conditional capture sequence from the [Cisco packet flow troubleshooting guide, section 4.7](https://www.cisco.com/c/dam/en/us/td/docs/routers/csr1000/technical_references/CSR-Packet-Flow-Troubleshooting-Guide.pdf#page=18). NetForge uses a directional pair in `debug platform condition ipv4 <source> <destination>` and supports `debug platform condition interface <port> ingress`. One condition is required. If both are present, both must match. Use `debug platform condition start`, generate traffic from the actual source and inspect `show platform packet-trace summary` or `show platform packet-trace packet <number>`. The separate `debug ip packet` console stream honors the active filter. Raw simulator events remain intact. Stop with `debug platform condition stop` and `undebug all`. Stopping leaves the filters and recorded paths available. Remove filters with `clear platform condition all` and erase paths with `clear platform packet-trace statistics`.

Each path represents one IPv4 ingress visit on the selected device. A visit records the ingress PDU identifier, any parent and trigger identifiers, direction, IP protocol and available ICMP type. Processing steps use the device’s live forwarding decisions and final drop, consumption or acceptance for transmission. A transmitted packet can still be lost farther along the network. A visit without an observed terminal action remains incomplete. A reply, clone or new ingress receives its own identity. The device records no payload bytes and the path does not depend on the global PDU or trace buffers. The default circular buffer holds 16 visits, adjustable from 1 to 64, each limited to 24 steps. Eviction removes a whole visit. When steps exceed the limit the final slot holds the latest step and the display marks the omission.

`diagnostic baseline show ip route <address>` and `diagnostic compare show ip route <address>` are NetForge commands. The interface variant uses `show ip interface brief`. Each uses the ordinary read-only renderer. Up to eight distinct commands retain their own before and after results. Each sample accepts at most 16,384 characters. Comparison accounts for repeated lines and ignores line reordering. The Processes tab lets learners filter outcomes, select a visit, follow its steps, compare lookups and download a `netforge.packet-review/1` JSON report. Treat the addresses and routing details as classroom data.

Captures, comparisons and debug subscriptions are volatile. The school grader reproduces the investigation from its input journal. An exported report or a restored topology alone cannot earn the evidence points. IPv6 tracing, broader health and scale scenarios and the remaining P5 checks are still open.

#### 50-router diagnostic check

`accept.p5.diagnostics-scale.test.ts` is an explicit gate-project test. A client and a server sit on opposite sides of a chain of 50 two-port routers. The test disables the global trace and packet history, activates an eight-visit buffer on each router and follows five ICMP echo requests. Each request keeps its identity, loses one TTL unit per router and takes the expected next hop. A scheduled withdrawal at R25 then drops five requests there. No downstream router records those requests. Reinstalling the route restores all five replies. Each router retains eight paths with seven evictions on the first 25 routers and two on the last 25. This covers static IPv4 forwarding and the diagnostic buffers. Dynamic routing, convergence and other scale gates are separate checks.

On AC power with no other Vitest project active, run the preflight and the targeted test from the repository root.

```powershell
powershell -NoProfile -File scripts/preflight-ac.ps1
if ($LASTEXITCODE -eq 0) {
  npm run test -w @netforge/engine -- --project gate --maxWorkers 1 --minWorkers 1 accept.p5.diagnostics-scale
}
```
