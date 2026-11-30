# IPv6 first-hop security

NetForge's P4 implementation adds RA Guard, DHCPv6 Guard and Neighbor Discovery inspection to managed switch ingress. Policies run before source MAC learning and forwarding. They produce packet drops with interface/configuration provenance, readable canvas labels and live console counters. No policy changes the historical P1/P2/P3 defaults until explicitly configured.

## Router and DHCPv6 guards

```
ipv6 nd raguard policy ROUTER
 device-role router
!
ipv6 dhcp guard policy SERVER
 device-role server
!
interface FastEthernet0/1
 switchport mode access
 ipv6 nd raguard
 ipv6 dhcp guard
!
interface GigabitEthernet0/1
 switchport mode access
 ipv6 nd raguard attach-policy ROUTER
 ipv6 dhcp guard attach-policy SERVER
!
```

A bare RA guard uses the host role and blocks router advertisements and redirects. A bare DHCPv6 guard uses the client role and blocks UDP source port 547, including server-to-relay traffic. Router/server policies authorize those messages. `trusted-port` explicitly bypasses that family's inspection; an authorized role otherwise retains malformed-header checks. Removing a named policy leaves attached ports under the restrictive default. Removing an attachment by a different policy name has no effect.

Both families walk the complete IPv6 wire header chain rather than relying on NetScope's display layer count. The walk advances through the declared IPv6 payload, so long extension chains cannot conceal a first-hop message. Incomplete extension/upper headers in first fragments are rejected. Later fragments pass without interpreting their payload as a transport header; blocked first fragments cannot complete a valid datagram. RA Guard examines link-local packets with hop limit 255; receivers validate other RA prerequisites. Unknown next headers are denied by default, with the explicit NetForge policy control `unknown-next-header permit`. ESP is treated as an upper protocol, without pretending its encrypted payload is visible.

The parser supports Hop-by-Hop, Routing, Destination Options, Fragment and Authentication header traversal. It validates TCP data-offset length, UDP length availability and the fixed ICMPv6 message header. IPv6 jumbograms and SEND/CGA are outside this simulation. See [packet reassembly](PACKET-REASSEMBLY.md) for destination fragment and extension processing.

## Neighbor ownership

```
ipv6 neighbor binding vlan 10 2001:db8:10::1 interface GigabitEthernet0/1 02:00:00:00:00:01
ipv6 nd inspection policy CLIENTS
 tracking enable
 limit address-count 4
!
interface FastEthernet0/1
 ipv6 nd inspection attach-policy CLIENTS
!
```

Static bindings pin an IPv6 address to its VLAN, logical port and unicast MAC. `ipv6 nd inspection` without a named policy requires static bindings. Named policies default to the same restriction. `tracking enable` permits bounded learning from valid DAD, NS and NA messages when no conflicting ownership exists. `tracking disable` removes learned bindings for attached ports; it preserves static configuration. `device-role router` permits router control messages but still validates their bindings. `trusted-port` bypasses ND inspection on that attachment.

ND inspection checks hop limit, ICMPv6 code and checksum, fixed header lengths, option lengths, source/target link-layer options, unicast targets, unspecified-source restrictions, solicited multicast advertisements, router roles and matching ownership. Fragmented ND is refused, including atomic fragments. A forged advertisement cannot claim an address already bound to another port or MAC in the VLAN. A failed advertisement that names several addresses creates no partial binding. A DAD probe for an existing address can reach its owner so normal duplicate-address detection still works; that probe does not replace ownership.

Learning is a first-claim model, not cryptographic identity. Pin critical infrastructure addresses before admitting clients; the simulator does not claim to defeat a hostile endpoint that makes the first valid claim to an otherwise unknown address. Multiple endpoints that spoof the same MAC on the same switch attachment require additional identity controls.

Limits and lifecycle:

- At most 4,096 static plus learned bindings participate in inspection; CLI static configuration refuses a new entry once its static limit is reached. Oversized imported static lists are bounded at 4,096 entries and unmatched traffic is denied.
- A learning policy allows 64 addresses per port by default; `limit address-count` accepts 1–1,024 and includes static addresses on that port.
- Learned bindings expire after 300 simulated seconds without matching source traffic. One device timer tracks the nearest expiry. Valid subsequent NS/NA traffic can relearn an expired unclaimed address.
- Static bindings override learned bindings. Link loss, switchport membership changes, VLAN deletion, tracking disable and inspection removal clear affected learned state.
- Static entries persist in configuration. Learned state rebuilds from packets after boot and from the input journal during replay; JSON configuration import does not deserialize an unchecked learned table.

Configure policies on the logical Port-channel. The console refuses policies on existing member ports and refuses joining a guarded physical port to a channel. Imported physical RA/DHCP guards remain restrictive; an imported ND policy on a bundled member blocks forwarding until the policy is moved to the bundle. Static ND bindings for channel members must name the logical attachment.

## Inspection and verification

```
show ipv6 nd raguard
show ipv6 dhcp guard
show ipv6 nd inspection
show ipv6 neighbor binding
```

These show commands support normal output filters. Guard counters count packets evaluated by each family; an earlier guard can drop a packet before a later family sees it. ND output includes learned/conflict counts and the latest denial reason. A missing named RA/DHCP policy is visibly labeled as using default restrictions.

Maintained tests cover pure wire decisions, configuration round-trips, live switched links, DHCPv6/SLAAC/echo survival, neighbor-cache poisoning before and after inspection, expiry/relearning, exact removal, Port-channel validation and deterministic repeated worlds. The actual browser walkthrough is `apps/web/test/browser/security-ipv6.mjs`: import a misconfigured topology, diagnose RA drops, authorize the router, obtain addresses, ping, inspect bindings/counters and export configuration.

The implementation is staged locally. The school Compose deployment and P4 course availability are governed by the remaining roadmap release gates; these controls alone do not complete a course.

## Primary references

- [RFC 7113: RA Guard implementation advice](https://www.rfc-editor.org/rfc/rfc7113.html) informs complete header traversal, first-fragment inspection and unknown-header handling.
- [RFC 7610: DHCPv6 Shield](https://www.rfc-editor.org/rfc/rfc7610.html) describes the server/client-facing filtering model.
- [RFC 4861: Neighbor Discovery](https://www.rfc-editor.org/rfc/rfc4861.html) supplies message and option validation rules.
- [RFC 6980: ND fragmentation prohibition](https://www.rfc-editor.org/rfc/rfc6980.html) supplies the fragmented-ND restriction.
- [Cisco first-hop security configuration](https://www.cisco.com/c/en/us/td/docs/switches/lan/c9000/sec-crypto/fhs-sisf/fhs-and-sisf-configuration-guide/ipv6-first-hop-security.html) documents policy attachments and logical-channel restrictions. NetForge implements the documented subset above, not every vendor option.
- [Cisco ND inspection reference](https://www.cisco.com/c/en/us/td/docs/ios-xml/ios/ipv6_fhsec/configuration/15-sy/ip6-nd-inspect.pdf) provides the historical policy vocabulary. Current Cisco platforms replace legacy ND inspection with SISF device tracking; this teaching model retains the roadmap's ND-inspection terminology.
