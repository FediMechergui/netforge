# P3c scope audit

Audit date: 2026-11-24. Marker: W7. The implementation, course inventory, final checks and browser run passed;
the evidence is recorded in ARCHITECTURE-P3C.md section 14. This audit covers P3c. The separately authorized platform,
cybersecurity and CCNP work remains tracked in DEVELOPMENT-STATUS.md.

## Approved features

All 38 ids match ARCHITECTURE-P3C section 8.5c. Each links to an executable acceptance proof, including web-only
features. No approved item is cut. C8 means the scale gate; speculative SPF optimizations are not claimed.

| Id | Delivered scope | State | Acceptance evidence |
|---|---|---|---|
| S40 | Hot-path profiling | Implemented; verified at W7 | [accept.p3c.hot-path.test.ts](../packages/engine/test/accept.p3c.hot-path.test.ts) |
| S39 | Quiet settling | Implemented; verified at W7 | [accept.p3c.quiet-settle.test.ts](../packages/engine/test/accept.p3c.quiet-settle.test.ts) |
| C32 | Demux removal and VLAN trace filter | Implemented; verified at W7 | [accept.p3c.demux-and-vlan-filter.test.ts](../packages/engine/test/accept.p3c.demux-and-vlan-filter.test.ts) |
| S4 | Multi-area OSPF | Implemented; verified at W7 | [accept.p3c.ospf-multiarea.test.ts](../packages/engine/test/accept.p3c.ospf-multiarea.test.ts), [accept.p3c.ospfv3.test.ts](../packages/engine/test/accept.p3c.ospfv3.test.ts) |
| S5 | OSPF authentication | Implemented; verified at W7 | [accept.p3c.ospf-auth.test.ts](../packages/engine/test/accept.p3c.ospf-auth.test.ts) |
| S6 | OSPFv3 | Implemented; verified at W7 | [accept.p3c.ospfv3.test.ts](../packages/engine/test/accept.p3c.ospfv3.test.ts) |
| C7 | OSPF database MTU checks | Implemented; verified at W7 | [accept.p3c.ospf-mtu.test.ts](../packages/engine/test/accept.p3c.ospf-mtu.test.ts) |
| S11 | IPv6 ACLs | Implemented; verified at W7 | [accept.p3c.acl-ipv6.test.ts](../packages/engine/test/accept.p3c.acl-ipv6.test.ts) |
| S15 | IP source guard | Implemented; verified at W7 | [accept.p3c.ip-source-guard.test.ts](../packages/engine/test/accept.p3c.ip-source-guard.test.ts) |
| S16 | Storm control | Implemented; verified at W7 | [accept.p3c.storm-control.test.ts](../packages/engine/test/accept.p3c.storm-control.test.ts) |
| S10 | ACL workbench | Implemented; verified at W7 | [accept.p3c.acl-workbench.test.ts](../packages/engine/test/accept.p3c.acl-workbench.test.ts) |
| S17a | MTU/DF and fragment matching | Implemented; verified at W7 | [accept.p3c.mtu-df.test.ts](../packages/engine/test/accept.p3c.mtu-df.test.ts) |
| S22 | WAN/VPN explorer | Implemented; verified at W7 | [concept.wan.model.test.ts](../apps/web/test/concept.wan.model.test.ts) |
| S26 | Neighbours overlay | Implemented; verified at W7 | [neighbours-model.test.ts](../apps/web/test/neighbours-model.test.ts) |
| S35 | CDP/LLDP-MED voice policy | Implemented; verified at W7 | [accept.p3c.cdp-voice-vlan.test.ts](../packages/engine/test/accept.p3c.cdp-voice-vlan.test.ts) |
| S36a | GRE recursion hold | Implemented; verified at W7 | [accept.p3c.gre-recursion.test.ts](../packages/engine/test/accept.p3c.gre-recursion.test.ts) |
| S41 | CDP mismatch diagnostics | Implemented; verified at W7 | [accept.p3c.cdp-mismatch.test.ts](../packages/engine/test/accept.p3c.cdp-mismatch.test.ts) |
| S28 | YANG browser | Implemented; verified at W7 | [concept.yang.test.ts](../apps/web/test/concept.yang.test.ts) |
| S29 | Storage and TFTP | Implemented; verified at W7 | [accept.p3c.tftp.test.ts](../packages/engine/test/accept.p3c.tftp.test.ts) |
| S30 | Image upgrade and boot | Implemented; verified at W7 | [accept.p3c.image.test.ts](../packages/engine/test/accept.p3c.image.test.ts) |
| S31 | Password recovery | Implemented; verified at W7 | [accept.p3c.password-recovery.test.ts](../packages/engine/test/accept.p3c.password-recovery.test.ts) |
| S33 | SNMP agent and manager | Implemented; verified at W7 | [accept.p3c.snmp.test.ts](../packages/engine/test/accept.p3c.snmp.test.ts) |
| S34 | Local SPAN | Implemented; verified at W7 | [accept.p3c.span.test.ts](../packages/engine/test/accept.p3c.span.test.ts) |
| S8 | Convergence measurement | Implemented; verified at W7 | [accept.p3c.convergence.test.ts](../packages/engine/test/accept.p3c.convergence.test.ts) |
| S7 | OSPF database browser | Implemented; verified at W7 | [routing.lsdb-model.test.ts](../apps/web/test/routing.lsdb-model.test.ts), [routing.lsdb-model.summary.test.ts](../apps/web/test/routing.lsdb-model.summary.test.ts) |
| C8 | 50-router OSPF scale gate | Implemented; verified at W7 | [accept.p3c.ospf-scale-multiarea.test.ts](../packages/engine/test/accept.p3c.ospf-scale-multiarea.test.ts) |
| S23 | ACL placement advisor | Implemented; verified at W7 | [accept.p3c.acl-advisor.test.ts](../packages/engine/test/accept.p3c.acl-advisor.test.ts) |
| S12 | ACL logging/unreachable extras | Implemented; verified at W7 | [accept.p3c.acl-extras.test.ts](../packages/engine/test/accept.p3c.acl-extras.test.ts) |
| S14 | ARP ACL and DAI validation | Implemented; verified at W7 | [accept.p3c.dai-acl.test.ts](../packages/engine/test/accept.p3c.dai-acl.test.ts) |
| S36b | IPv6 over GRE | Implemented; verified at W7 | [accept.p3c.gre-ipv6.test.ts](../packages/engine/test/accept.p3c.gre-ipv6.test.ts) |
| C16 | PPP through CSU/cloud | Implemented; verified at W7 | [accept.p3c.ppp-csu.test.ts](../packages/engine/test/accept.p3c.ppp-csu.test.ts) |
| C17 | GRE keepalives and keys | Implemented; verified at W7 | [accept.p3c.gre-keepalive.test.ts](../packages/engine/test/accept.p3c.gre-keepalive.test.ts) |
| C22 | Playbook execution | Implemented; verified at W7 | [accept.p3c.playbook.test.ts](../packages/engine/test/accept.p3c.playbook.test.ts) |
| C23 | SNMPv3 | Implemented; verified at W7 | [accept.p3c.snmpv3.test.ts](../packages/engine/test/accept.p3c.snmpv3.test.ts) |
| S27 | API client desktop | Implemented; verified at W7 | [desktop.api-client.world.test.tsx](../apps/web/test/desktop.api-client.world.test.tsx), [desktop.api-client.test.tsx](../apps/web/test/desktop.api-client.test.tsx) |
| C26 | Controller explorer | Implemented; verified at W7 | [concept.sdn.model.test.ts](../apps/web/test/concept.sdn.model.test.ts) |
| S38 | Packet-capture grading | Implemented; verified at W7 | [accept.p3c.packet-seen.test.ts](../packages/engine/test/accept.p3c.packet-seen.test.ts) |
| R63d | Debug output at a partially typed prompt | Implemented; verified at W7 | [accept.p3c.debug-midline.test.ts](../packages/engine/test/accept.p3c.debug-midline.test.ts) |

## Health and course gates

| Item | Evidence and disposition |
|---|---|
| H1 | Frozen P1/P2/P3 digest, export and lab-status suites; only sanctioned P3 entries changed. |
| H2 | P3c catalog active; staged.world now wraps production derivations. Historical-stage and factory-overlay tests remain. |
| H3 | Explicit fast/slow/gate projects and scripts/preflight-ac.ps1; full runs serialize on AC. |
| H4 | S40 hot-path acceptance and the preserved replay digests. |
| H5 | Lazy curriculum/concept chunks and bundle.engine-imports.lint.test.ts; production build is a gate. |
| H6 | C32 acceptance plus VLAN trace filtering; no unused demux contract is advertised. |
| H7 | S39 quiet-settle acceptance, including the static/LACP wrong answer. |
| X1 | Real catalog, CLI-less model condition and accept.p3c.silence; all new services dormant without configuration. |
| X2 | 14 modules, 40 stable lesson ids, 26 CCNA 3 labs, 81 objectives. Five new labs at version 1; four expanded labs at version 2. |
| X3 | This audit, six integration checks, slow/gate runs, built-browser walkthrough and architecture exit record. Passed; see ARCHITECTURE-P3C.md section 14 and the W7 logs. |

The objective inventory is 59 lab, 13 theory, 6 untaught:P4 and 3 untaught:P5. The transition status was removed from
ObjectiveHandsOn. The four theory promotions are the WAN comparison, YANG browser, NETCONF recognition and controller
concepts; interactive concept tools are not represented as graded packet simulations. Every lesson fits its reading
and verified video budget, at most 45 minutes; the course totals 632 lesson minutes. The five practical video sources
and the RC25 attribution exceptions are recorded in p3c-video-verification.json.

The new acceptance files exercise all nine changed lab documents: every task initially fails, reference solutions
and interactive actions pass, grading leaves the learner world unchanged, incomplete solutions settle within the
clone cap, and three seeded runs produce identical complete traces, snapshots, exports and grades. Protocol-specific
wrong-answer tests cover area/backbone mismatches, disabled IPv6 forwarding, passive interfaces, authentication/MTU,
IPv6 ND denial, source guard, storm thresholds, monitoring ACL/SPAN/security-level mistakes, missing backups/wrong
boot state, failed playbooks and changed final runs. The lab-document suite checks every built-in JSON round trip
and live/headless grading, with explicit runtime-only evidence exceptions.

## Compatibility changes

W5b re-recorded only labs 06, 07, 17 and 20 in the frozen P3 export/status files. In the P3 trace digest, lab 06 was
unchanged; lab 07 gained configuration/authentication events, lab 17 gained dual-stack ACL events, and lab 20 gained
source-guard/storm configuration events. The other frozen lab keys and all P1/P2 records remain untouched by W5.
The version manifest gained five entries and bumped exactly those four existing labs. W4b changes remain recorded
under RC23; the last-run change-count fact is RC24. The optional-by-meaning contract suite retains storage, IPv6,
tracing and protocol fields whose absence preserves earlier files. Public exports use production contracts, pure
models and required service seams; no test staging data is exported.

## Deferred work remains explicit

| Destination | Scope |
|---|---|
| P3b | Docker Compose school platform, identity, tenants, studio, assignments, isolated grading, collaboration, instructor controls, LMS and analytics; ARCHITECTURE-P3B.md. |
| P4 | PPPoE, FTP, fragmentation/reassembly, IPv6 IPsec payloads, crypto maps/IKEv1/remote VPN, flow export, RSPAN, AAA/802.1X, time-based ACLs, security range and courses; ARCHITECTURE-P4.md. |
| P5 | Advanced routing/BGP/VRF, multicast, advanced VPN/campus, multilink PPP, NETCONF/XML, USB storage, OSPF virtual links/ranges/stub/NSSA/SHA, OSPFv3 authentication/address families/browser, CCNP courses; ARCHITECTURE-P5.md. |
| Excluded by design | Invisible fair-queue defaults and clock drift; these remain excluded by the original roadmap decisions. |

CATALOG.md records current fidelity, including educational SNMPv3 privacy/SHA, simulated TLS/IPsec/SSH, scaled image
fixtures, bounded playbook modules, fixed storm-control windows and the lack of fragment generation in P3c.
