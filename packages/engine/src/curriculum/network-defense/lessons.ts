import type { CourseModule } from '../../contracts/curriculum.js';

export const NETWORK_DEFENSE_MODULES: readonly CourseModule[] = [
  {
    id: 'network-defense-segmentation',
    title: 'Segmentation',
    summary: 'Limit peer-to-peer Layer 2 traffic while preserving access to required routed services.',
    lessons: [
      {
        id: 'network-defense-05-private-vlans',
        title: 'Isolate peers without losing shared services',
        outcome: 'Build a primary and secondary private-VLAN domain, attach isolated and community endpoints, and verify allowed gateway and denied lateral paths.',
        theory: '',
        lab: 'def-pvlan',
        estimatedMinutes: 18,
        topic: 'Segmentation',
      },
    ],
  },
  {
    id: 'network-defense-ipv6-first-hop',
    title: 'IPv6 first-hop defense',
    summary: 'Protect IPv6 router advertisements and DHCPv6 service replies at the switch ingress.',
    lessons: [
      {
        id: 'network-defense-06-ipv6-first-hop',
        title: 'Keep the real router and block rogue IPv6 services',
        outcome: 'Authorize the expected router and DHCPv6 server attachment, block rogue first-hop traffic, and verify that the client still receives a valid lease and route.',
        theory: '',
        lab: 'def-ipv6-guard',
        estimatedMinutes: 18,
        topic: 'IPv6 first-hop defense',
      },
    ],
  },
  {
    id: 'network-defense-stateful-policy',
    title: 'Stateful access control',
    summary: 'Separate replies from unsolicited connections and restrict which applications and pages staff can use.',
    lessons: [
      {
        id: 'network-defense-07-reflexive-acls',
        title: 'Allow return traffic for sessions clients opened',
        outcome: 'Schedule weekday gateway checks, allow replies to a client session and block unsolicited inbound traffic.',
        theory: '',
        lab: 'def-dynamic-acl',
        estimatedMinutes: 24,
        topic: 'Stateful access control',
      },
      {
        id: 'network-defense-zones',
        title: 'Open the staff portal and protect the return path',
        outcome: 'Inspect HTTP and echo across two security zones, read the session table and verify logged denials.',
        theory: '', lab: 'def-zones', estimatedMinutes: 30, topic: 'Stateful access control',
      },
      {
        id: 'network-defense-application-policy',
        title: 'Publish a catalog without exposing drafts',
        outcome: 'Combine application, host and path checks on a zone pair. Verify the matched rule and the response at each endpoint.',
        theory: '', lab: 'def-application-policy', estimatedMinutes: 28, topic: 'Stateful access control',
      },
      {
        id: 'network-defense-ips',
        title: 'Tune a sensor for the import queue',
        outcome: 'Compare alerts with prevention and narrow an overbroad signature using a marked request and four legitimate controls.',
        theory: '', lab: 'def-ips', estimatedMinutes: 26, topic: 'Stateful access control',
      },
    ],
  },
  {
    id: 'network-defense-access-layer',
    title: 'Access-layer defense',
    summary: 'Establish trusted DHCP boundaries and bind ARP and IPv4 traffic to learned endpoint identity.',
    lessons: [
      {
        id: 'network-defense-08-access-layer',
        title: 'Stop rogue DHCP and address spoofing',
        outcome: 'Protect a user VLAN from rogue DHCP replies, forged ARP, spoofed IPv4 sources and broadcast overload without blocking its legitimate clients or static server.',
        theory: '',
        lab: 'def-access-layer',
        estimatedMinutes: 22,
        topic: 'Access-layer defense',
      },
    ],
  },
  {
    id: 'network-defense-management-plane',
    title: 'Management-plane defense',
    summary: 'Protect device access with SSH, local and central identities, source restrictions and session accounting.',
    lessons: [
      {
        id: 'network-defense-09-management-access',
        title: 'Restrict device management to named administrators',
        outcome: 'Replace cleartext shared access with SSH and local identities, restrict remote sessions to the management host, and prove permitted and refused logins.',
        theory: '',
        lab: 'def-management',
        estimatedMinutes: 20,
        topic: 'Management-plane defense',
      },
      {
        id: 'network-defense-aaa',
        title: 'Keep recovery access without overriding a rejection',
        outcome: 'Use RADIUS for SSH, preserve operator privileges, test an outage and match accounting records.',
        theory: '', lab: 'def-aaa', estimatedMinutes: 34, topic: 'Device identity',
      },
      {
        id: 'network-defense-nac',
        title: 'Admit a desk without opening the staff VLAN',
        outcome: 'Trace 802.1X and RADIUS, restrict silent guests, and revoke access when endpoint posture changes.',
        theory: '', lab: 'def-nac', estimatedMinutes: 38, topic: 'Device identity',
      },
    ],
  },
  {
    id: 'network-defense-site-vpn',
    title: 'Site-to-site VPN',
    summary: 'Negotiate IPsec protection between sites and verify that the provider cannot read inner traffic.',
    lessons: [
      {
        id: 'network-defense-10-site-to-site-vpn',
        title: 'Protect the site tunnel with IPsec',
        outcome: 'Configure matching IKEv2 identities and profiles, establish an IPsec security association, and verify that only encrypted ESP crosses the provider path.',
        theory: '',
        lab: 'def-site-vpn',
        estimatedMinutes: 18,
        topic: 'Site-to-site VPN',
      },
    ],
  },
  {
    id: 'network-defense-security-telemetry',
    title: 'Security telemetry',
    summary: 'Collect a real notification, copy packets to a sensor, and compare management protocol visibility.',
    lessons: [
      {
        id: 'network-defense-11-security-sensors',
        title: 'Collect evidence without disturbing traffic',
        outcome: 'Restrict monitoring to the NMS, receive a link event, mirror traffic to an analyzer, and explain what v2c exposes compared with the simulator’s v3 privacy model.',
        theory: '',
        lab: 'def-sensors',
        estimatedMinutes: 24,
        topic: 'Security telemetry',
      },
      {
        id: 'network-defense-remote-sensor',
        title: 'Observe a branch from the operations room',
        outcome: 'Trace a mirrored conversation across two tagged trunks and validate the analyzer capture against the live branch exchange.',
        theory: '', lab: 'def-rspan', estimatedMinutes: 25, topic: 'Security telemetry',
      },
    ],
  },
  {
    id: 'network-defense-endpoint-containment',
    title: 'Endpoint containment',
    summary: 'Quarantine an inert fixture indicator while retaining evidence and a needed service.',
    lessons: [
      {
        id: 'network-defense-12-endpoint-containment',
        title: 'Contain a host without taking down its service',
        outcome: 'Enable allowlisting and endpoint protection, quarantine an authored inert indicator without executing it, and verify the approved service remains available.',
        theory: '',
        lab: 'def-endpoint',
        estimatedMinutes: 20,
        topic: 'Endpoint containment',
      },
    ],
  },
  {
    id: 'network-defense-remote',
    title: 'Remote access',
    summary: 'Decide which web requests belong inside a staff session and when that access must end.',
    lessons: [{
      id: 'network-defense-remote-vpn',
      title: 'Which library pages belong on the VPN?',
      outcome: 'Verify the portal identity, separate public and private web routes, restrict a staff page and end a live session when a temporary assignment finishes.',
      theory: '', lab: 'def-remote-vpn', estimatedMinutes: 30, topic: 'Remote access',
    }],
  },
  {
    id: 'network-defense-broadband',
    title: 'Access and file transfer',
    summary: 'Follow a broadband connection from discovery to a complete file transfer.',
    lessons: [{
      id: 'network-defense-service-transfer',
      title: 'Why does sign-in work when the download stalls?',
      outcome: 'Connect a remote library, fit TCP segments into the access link and verify a read-only file transfer after a disconnect.',
      theory: '', lab: 'def-service-transfer', estimatedMinutes: 35, topic: 'Access and file transfer',
    }],
  },
  {
    id: 'network-defense-final',
    title: 'Defense capstone',
    summary: 'Recover a branch service, contain an incident and measure what still reaches the server.',
    lessons: [{
      id: 'network-defense-capstone',
      title: 'Reopen the library returns desk',
      outcome: 'Restore returns processing and keep ordinary visits working while stopping three scripted requests.',
      theory: '', lab: 'def-capstone', estimatedMinutes: 40, topic: 'Defense capstone',
    }],
  },
];
