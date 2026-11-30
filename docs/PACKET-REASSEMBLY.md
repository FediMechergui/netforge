# Packet fragmentation and IPv6 extensions

P4 implementation notes, 2026-11-26. These features are staged in the simulator sources. The running school deployment still uses its verified P3b build. This document does not mark any security course complete.

## Enable an exercise

The following commands are **NetForge simulator controls**, not vendor CLI syntax. On a network device enter global configuration mode; on a simulated host enter the same controls in its host shell. They are also accepted by the normal configuration API and saved in the topology.

```text
ip fragmentation
ip fragmentation overlap drop
ipv6 reassembly
```

`ip fragmentation` enables IPv4 splitting at physical and tunnel egress MTUs, destination reassembly, and reassembly at configured NAT boundaries. `ipv6 reassembly` enables destination reassembly and the supported IPv6 extension processing described below. It does not make IPv6 routers fragment transit traffic: oversized IPv6 traffic retains Packet Too Big behavior.

Historical configurations contain none of these controls, so their forwarding defaults, topology versions and recorded packet digests retain their previous behavior. All existing defaults profiles remain unchanged. An authored security lab must configure the endpoints and gateways that need these capabilities.

The default IPv4 overlap policy discards the entire datagram. `first` and `last` deliberately model different endpoint policies for evasion comparisons. IPv6 always discards overlaps, including exact duplicate fragments. `no ip fragmentation overlap` restores `drop`. Disabling reassembly or changing its policy clears pending contexts and cancels their expiry timer.

```text
show ip reassembly
show ipv6 reassembly
```

These commands report real incomplete contexts, received bytes, missing first headers, fixed deadlines, memory use and completion/drop/duplicate/overlap counters. Empty buffers are reported explicitly. Packet fields, debug traces and PDU parent/trigger relationships show the individual fragments and the rebuilt datagram in the existing capture and provenance tools.

## Packet behavior

- IPv4 fragmentation uses the actual egress IP MTU. Non-final payload lengths align to eight bytes; re-fragmentation preserves absolute offsets and the original More Fragments flag. Only options with the copy bit set appear in later fragments. Transport checksums are retained from the original complete datagram.
- Neighbor resolution queues the original datagram and splits it after resolution. A single large packet therefore does not fill the ARP queue with its own fragments. The existing five-datagram ARP queue remains bounded.
- Locally originated, non-DF, unfragmented IPv4 packets with the default zero identification receive a deterministic identification while this feature is enabled. Explicit nonzero identifications and injected wire fragments retain their values.
- A destination delivers one rebuilt datagram only after every byte, the first header and a consistent final length have arrived. NAT assembles before translating so port rewriting and transport checksums operate on a complete datagram. Normal egress can fragment the translated packet again.
- An IPv4 DF packet retains its MTU failure and eligible ICMP fragmentation-needed response. GRE and IPsec tunnel paths apply their effective inner MTU. Simulated protection labels and flow/provenance relationships survive splitting and reassembly.
- IPv4 exact duplicates are ignored without extending the deadline. Strict overlap rejection leaves a small discarded-context record until the original deadline, so later pieces cannot revive the datagram. Missing-first expiry produces no ICMP error; eligible incomplete assemblies with a first header request the appropriate reassembly-time-exceeded message through the real ICMP daemon.
- IPv6 atomic fragments are independent of an incomplete datagram with the same identity. The first fragment must contain the complete supported header chain. Fragmented Neighbor Discovery, including atomic ND, is refused.
- Reassembly preserves CE congestion marks. Combining Not-ECT with ECN-capable fragments is refused. A mixture of ECT(0) and ECT(1) without CE resolves to ECT(0), the simulator's documented deterministic policy.
- Capture decodes transport fields only from the first fragment. Later fragments remain opaque; partial transport checksums are unknown rather than falsely reported as invalid. Whole rebuilt datagrams receive normal checksum verification.

## Bounds and supported IPv6 options

Each receiving IP stack has at most 64 contexts, 2 MiB of allocated payload/presence buffers, 2,048 fragments per datagram and a 60-second lifetime measured from first arrival. The IP datagram limit is 65,535 bytes, with header lengths accounted for. Context metadata and fragment-range records are also bounded by those limits. Jumbograms are not implemented.

IPv6 processing accepts Pad1, PadN, Router Alert and the skip behavior of unknown options. It implements the four option action-bit behaviors, including the multicast exception for ICMP Parameter Problem, and reports the actual offending-byte pointer. Destination Options are inspected at the destination; Hop-by-Hop Options must follow the base header immediately. A supported chain has at most 16 extension headers and 4,096 header bytes. Fragmentable headers are processed after reassembly. Existing routing-header rejection and normal IPv6 routing/ACL behavior continue to apply. This does not claim every possible extension-header protocol.

The implementation follows the relevant behavior in [RFC 791](https://www.rfc-editor.org/rfc/rfc791), [RFC 8200](https://www.rfc-editor.org/rfc/rfc8200), [RFC 5722](https://www.rfc-editor.org/rfc/rfc5722), [RFC 6946](https://www.rfc-editor.org/rfc/rfc6946), [RFC 6980](https://www.rfc-editor.org/rfc/rfc6980), and [RFC 3168 section 5.3](https://www.rfc-editor.org/rfc/rfc3168#section-5.3). The overlap experiments and simulator enable controls are explicit teaching choices.

## Verification and remaining delivery

Focused checks cover exact wire bytes, options, re-fragmentation, checksums, out-of-order arrival, gaps, duplicates, overlaps, fixed expiry, context/buffer limits, cancellation, atomic fragments, ND refusal, ECN, actual routed echoes, NAT in both directions, and GRE end-to-end delivery. The integrated fragment run passed 47 tests (`.p4-fragment-integrated-tests2.log`); the later five IPv6 option tests passed, including an actual ICMP response (`.p4-fragment-options-tests.log`). Engine TypeScript passed (`.p4-fragment-options-tsc.log`). The full fast run covered 8,631 tests; its 12 CLI inventory/metadata failures were corrected and all 221 affected checks pass. All 380 slow/replay/digest tests pass. The maintained browser walkthrough passes (`.p4-fragment-browser2.log`), including actual console traffic and JSON configuration export.

First-hop IPv6 switch guards, fragment-aware security sensor policy, graded evasion exercises and the security courses remain required roadmap work. No P4 release gate is claimed here.
