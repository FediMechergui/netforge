# Scheduled and reflexive access lists

P4 implementation record, 2026-11-26. Scheduled IPv4 extended and IPv6 ACLs and bounded reflexive IPv4 session rules are implemented locally. Network defense now has a third lesson and graded exercise for stateful return traffic. The broader security courses and final P4 release gate remain unfinished.

## Device-clock schedules

`time-range NAME` creates a named schedule. Names contain 1–64 letters, digits, dots, underscores or hyphens. A device supports at most 128 schedules, each with one absolute interval and up to 64 recurring intervals.

```text
time-range SCHOOL
 absolute start 00:00 1 Jan 2025 end 00:00 1 Jan 2026
 periodic weekdays 08:00 to 12:00
 periodic monday 14:00 to 17:00
!
ip access-list extended BUSINESS
 permit tcp any any eq www time-range SCHOOL log-input
 deny ip any any
!
ipv6 access-list BUSINESS6
 permit tcp any any eq www time-range SCHOOL log
 deny ipv6 any any
```

Recurring rows are alternatives; the absolute interval additionally limits every row. Absolute start or end may be omitted, but at least one must be present. A new absolute command replaces the previous interval. `no periodic` removes all recurring rows; the complete `no periodic …` command removes only that interval. The corresponding absolute removal can be bare or name the complete current interval.

Recurring rows accept individual weekdays, lists of weekdays, `weekdays`, `weekend` and `daily`. An overnight interval such as `periodic friday 22:00 to 02:00` ends on Saturday. Explicit different endpoint days describe a continuous weekly interval, including week wrap: `periodic saturday 22:00 to monday 08:00`. Different endpoint day lists are refused because they are ambiguous. Equal start and end times are refused; an empty schedule is inactive.

All intervals use the device's configured timezone and deterministic calendar clock. The start is included and the end is excluded, at the exact minute boundary. Setting the clock, NTP synchronization, changing timezone and editing a schedule affect subsequent decisions immediately. An unset device uses its displayed unsynchronized clock; there is no hidden real-world time source. Network devices still reset their nonpersistent clock on a topology reload. A recorded input journal reproduces clock commands and packet outcomes.

Missing, malformed and oversized schedules are inactive. An inactive permit **or deny** entry is skipped, so the remaining ACL order still decides the packet. An ACL containing only an inactive permit therefore reaches its implicit deny. Timed rules are accepted in IPv4 named/numbered extended lists and IPv6 named lists; standard source-only ACLs retain their existing syntax.

`show time-range [NAME]` shows the current clock, definitions and active/inactive state. The ACL workbench exposes the same schedules, and packet tests, draft comparisons, placement guidance and live grading use the displayed world's clock. NAT evaluates schedules when choosing a new translation; existing translations retain their established lifecycle. QoS uses the same matcher and invalidates compiled schedules when their configuration changes. Reads and previews do not increment hit counters or create traffic.

## Reflexive reverse-flow sessions

Named extended IPv4 ACLs can create a temporary reverse-flow permit with `reflect`, then match it in the opposite direction with `evaluate`:

```text
ip reflexive-list timeout 60
ip access-list extended OUTBOUND
 permit tcp any any reflect TCPFLOWS timeout 30
!
ip access-list extended INBOUND
 evaluate TCPFLOWS
 deny ip any any
!
interface GigabitEthernet0/1
 ip access-group OUTBOUND out
 ip access-group INBOUND in
```

The reflect rule must be a TCP or UDP permit in a named extended list. The evaluator is an ordered permit row and must appear before any fallback that would deny the return packet. Session identity includes the reverse addresses and transport ports; the two ACL entries must use the same dynamic-list name. A per-rule timeout overrides the device default, which is 300 seconds unless configured. Supported time-range and logging tails remain ordinary ACL entry properties.

The ACL process holds at most 1,024 sessions. TCP reset removes its session immediately. After a FIN has been observed in both directions, a five-second close grace remains; until then, a matching packet refreshes the idle timer. Expiration is a deterministic scheduler event and is reproduced from packet/configuration replay. The runtime rows include creator and latest PDU IDs and interfaces, and `show access-lists dynamic` reads them without changing counters or traffic. Dynamic rows are not configuration and are not serialized as durable sessions.

This implementation does not reflect ICMP or other IP protocols, does not add reflexive rows to numbered ACLs, and does not claim hardware equivalence. The graded `def-dynamic-acl` exercise checks the configured rule order, a successful outbound HTTP probe with a matched reverse session, deterministic idle expiry after 31 simulated seconds, and an unsolicited inbound TCP probe denied at the interface. A P4 `waitBeforeMs` assertion advances only the disposable grader clone and is bounded to five simulated minutes and 200,000 events.

## Verification

Scheduled-ACL protocol/parser checks and the built browser walkthrough pass for actual routed IPv4/IPv6 traffic, timezone changes, missing schedules, NAT and QoS (`apps/web/test/browser/security-time-acl.mjs`, `.p4-time-acl-browser3.log`). For reflexive ACLs, the engine TypeScript check passes after the parser and lab authoring changes. No test suite, scenario acceptance run or browser walkthrough has been run for this reflexive slice, so those checks and the broader release gate remain outstanding.

## Primary references and fidelity

The syntax and local-clock combination of absolute and periodic intervals follow Cisco's [periodic command reference](https://www.cisco.com/E-Learning/bulk/public/tac/cim/cib/using_cisco_ios_software/cmdrefs/periodic.htm) and [ACL configuration guide](https://www.cisco.com/c/en/us/td/docs/switches/lan/c9000/security/acls/acls-configuration-guide/access-control-lists.html). Exact half-open boundaries, finite entity limits, fail-closed malformed imports and support on simulator catalog models are explicit simulator behavior, not a hardware certification claim. This implementation does not emulate TCAM reprogramming delays or daylight-saving transitions.

Reflexive work follows the named-list, reverse-flow, idle timeout and TCP close/reset concepts in Cisco's [IP session filtering guide](https://www.cisco.com/c/en/us/td/docs/ios-xml/ios/sec_data_acl/configuration/15-mt/sec-data-acl-15-mt-book/sec-cfg-ip-filter.html). The exact entity bound, close grace, persistence model, and supported protocol subset are explicit simulator behavior.
