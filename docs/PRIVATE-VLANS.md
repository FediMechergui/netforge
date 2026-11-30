# Private VLANs

P4 implementation, staged locally. This document describes the implemented simulator behavior; course and release status remains in `ARCHITECTURE-P4.md`.

A private domain has one primary VLAN, at most one isolated secondary, and zero or more community secondaries. All hosts can share the primary IP subnet. Isolated host ports reach mapped promiscuous ports. Hosts in one community also reach each other. Different communities and isolated peers cannot exchange Layer 2 traffic. The same decision applies to broadcast, multicast, unknown destinations and learned unicast destinations.

## Configure a domain

Create the secondary roles before associating them with the primary:

```text
vlan 101
 private-vlan isolated
exit
vlan 102,103
 private-vlan community
exit
vlan 100
 private-vlan primary
 private-vlan association 101-103
exit
interface FastEthernet0/1
 switchport mode private-vlan host
 switchport private-vlan host-association 100 101
 spanning-tree portfast
exit
interface FastEthernet0/2
 switchport mode private-vlan host
 switchport private-vlan host-association 100 102
 spanning-tree portfast
exit
interface GigabitEthernet0/1
 switchport mode private-vlan promiscuous
 switchport private-vlan mapping 100 101-103
exit
```

`private-vlan association add/remove LIST` changes the primary's associations. `switchport private-vlan mapping PRIMARY add/remove LIST` changes the secondaries served by a local promiscuous attachment. A secondary has one parent; a second isolated secondary is refused. VLAN 1 and 1002–1005 cannot be private VLANs.

## Trunks and routing

An ordinary trunk between private-aware switches carries the primary and all required secondaries:

```text
interface GigabitEthernet0/2
 switchport mode trunk
 switchport trunk allowed vlan 100-103
```

Configure the domain consistently on each switch. An upstream host frame uses its secondary wire tag; a downstream gateway frame uses the primary wire tag. The receiving switch reconstructs the forwarding direction from that tag. No hidden simulator annotation crosses the link. Primary and secondary traffic share the primary spanning-tree instance and primary CAM lookup namespace.

An isolated private trunk connects an ordinary downstream VLAN to the isolated side of a domain. It rewrites downstream primary traffic to the isolated secondary tag and accepts upstream traffic in that secondary:

```text
interface GigabitEthernet0/2
 switchport mode private-vlan trunk secondary
 switchport private-vlan association trunk 100 101
 switchport private-vlan trunk allowed vlan 100
```

The ordinary downstream switch carries VLAN 101. Isolation between hosts behind that same downstream attachment requires controls on the downstream switch. The private-aware switch isolates the whole attachment from its other isolated hosts.

A promiscuous private trunk presents primary VLANs to an ordinary router's dot1q subinterfaces:

```text
interface GigabitEthernet0/2
 switchport mode private-vlan trunk promiscuous
 switchport private-vlan mapping trunk 100 101-103
 switchport private-vlan trunk allowed vlan 100
```

Both private trunk modes support multiple domain mappings, normal VLANs, native VLAN selection and allowed-list replace/add/remove/except/all/none. A private trunk's allowed list contains the primary for each mapped domain. LACP, PAgP and static bundles retain the existing EtherChannel lifecycle and compare private roles/mappings for compatibility. Apply edits to the Port-channel; its members receive the same configuration. Private host/promiscuous access modes cannot form a bundle.

On a multilayer switch, map secondaries to the primary SVI:

```text
interface Vlan100
 private-vlan mapping 101-103
 ip address 10.50.0.254 255.255.255.0
 no shutdown
```

Only mapped secondaries can use that SVI. Secondary SVIs stay operationally down. Removing a mapping changes forwarding immediately. Layer 2 isolation does not prohibit a router from routing between hosts; use routed access policy where that separation is required.

## Diagnosis and lifecycle

```text
show vlan private-vlan
show interfaces private-vlan mapping
show interfaces FastEthernet0/1 switchport
show spanning-tree vlan 100
show mac address-table vlan 100
```

The port inspector identifies private roles and mappings. The VLAN table adds private-domain columns only when a private VLAN exists. Drop events explain invalid attachments and isolation through `vlan-filtered`. Tag translation remains visible in packet provenance.

Incomplete attachments fail closed. Ordinary access ports assigned to a private primary or secondary do not become implicit gateways. Orphaned/deleted secondary associations cannot forward; other valid secondaries remain usable. Invalid multi-parent or multiple-isolated domains are refused by the console and inactive when imported. Configuration and link changes invalidate the relevant learned forwarding state. Save/import and journal replay preserve roles, mappings, packet decisions and spanning-tree behavior.

Promiscuous secondary mappings constrain their local attachment. A primary-tagged frame crossing a standard private-aware trunk identifies the primary domain, not the originating gateway's local mapping list. Design domain/trunk boundaries and routed policy accordingly; the simulator does not invent an extra on-wire identity field. VTP does not distribute private-domain metadata: configure every participating switch explicitly.

The model uses one primary CAM entry per learned MAC instead of emulating a vendor's hardware replication/block-entry layout. Its configuration is bounded by the existing 1–4094 VLAN namespace, port inventory, topology size and packet scheduler limits.

## References and verification

The forwarding model and command families are based on the [Cisco private VLAN configuration guide](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9600/software/release/17-3/configuration_guide/vlan/b_173_vlan_9600_cg/configuring_private_vlans.html). NetForge's supported behavior and bounds are specified above; it does not reproduce every hardware restriction or license condition.

Maintained tests cover direction matrices, malformed configurations, full ping paths, SVI routing, normal trunk propagation, primary spanning-tree ownership, live mapping changes, source-MAC learning, frame classes, tag injection, ordinary-neighbor trunk translation, EtherChannel and exact journal replay. `apps/web/test/browser/security-private-vlan.mjs` exercises the built UI. Final gate evidence is recorded in `ARCHITECTURE-P4.md` after verification completes.
