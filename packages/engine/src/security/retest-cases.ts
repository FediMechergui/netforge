import { reviewLessons } from '../curriculum/review-lessons.js';
import type { ControlStudy } from '../contracts/control-review.js';

/**
 * Original, inert observations. The only inputs to a retest are this bounded table
 * and a set of control identifiers. Limits are per observation, before shared capacity.
 * Unlisted controls have no effect. The last two columns form the instructor rubric.
 */
type Sample = [id: string, time: string, detail: string, offered: number, limits: Record<string, number>, finding: string, required: number];
export interface ReviewCase extends Omit<ControlStudy, 'observations' | 'controls'> {
  controls: Record<string, string>;
  samples: Sample[];
  seed: number;
  topic: string;
  recovery?: Record<string, string>;
  outcome: string;
  principle: string;
  example: string;
  practice: string;
}

function lesson(id: typeof reviewLessons[number]['id']) {
  return reviewLessons.find(item => item.id === id)!;
}

export const reviewCases: readonly ReviewCase[] = [
  {
    ...lesson('eth-scanning'),
    unit: 'sessions',
    choices: { reachable: 'Reachable', closed: 'Closed', filtered: 'Filtered', unknown: 'Inconclusive' },
    controls: { private: 'Restrict the portal to school members', guests: 'Disable all guest access', offline: 'Pause all services' },
    samples: [
      ['S1','08:11','Portal journal records four completed student sessions.',4,{offline:0},'reachable',4],
      ['S2','08:12','Archive owner confirms no listener and a matching explicit refusal.',0,{},'closed',0],
      ['S3','08:13','Policy ledger records a denied guest request to the staff archive.',0,{},'filtered',0],
      ['S4','08:14','The health monitor lost its collector. The directory still lists an old service.',0,{},'unknown',0],
      ['S5','08:16','The portal journal confirms two completed guest sessions.',2,{private:0,guests:0,offline:0},'reachable',0],
      ['S6','08:17','Public catalog monitor confirms three successful guest sessions.',3,{guests:0,offline:0},'reachable',3],
    ],
  },
  {
    ...lesson('eth-lan-range'),
    unit: 'accepted events',
    choices: { cam: 'MAC table', arp: 'ARP binding', lease: 'DHCP trust', vlan: 'VLAN admission', tree: 'STP role', routine: 'Expected traffic' },
    controls: { binding: 'Enforce edge identity and address bindings', services: 'Require the trusted link for server and control traffic', tagged: 'Reject tagged traffic on access ports', freeze: 'Freeze all switch forwarding' },
    samples: [
      ['L1','09:01','The edge learned extra source identities beyond its allocation.',7,{binding:0,freeze:0},'cam',0],
      ['L2','09:02','A received address claim conflicts with the lease binding.',1,{binding:0,freeze:0},'arp',0],
      ['L3','09:03','A lease offer came from a classroom port.',1,{services:0,freeze:0},'lease',0],
      ['L4','09:04','The edge admitted a frame marked for the faculty segment.',1,{tagged:0,freeze:0},'vlan',0],
      ['L5','09:05','Root election accepted a control announcement from an edge port.',1,{services:0,freeze:0},'tree',0],
      ['L6','09:06','The distribution link delivered authorized leases and tagged traffic.',6,{freeze:0},'routine',6],
      ['L7','09:07','A registered workstation used its assigned address.',8,{freeze:0},'routine',8],
    ],
  },
  {
    ...lesson('eth-transport-range'),
    unit: 'deliveries',
    choices: { state: 'Missing session', overlap: 'Ambiguous fragments', stream: 'Stream conflict', valid: 'Valid transfer' },
    controls: { state: 'Require an established return session', consistent: 'Reject conflicting reassembly and stream bytes', fragments: 'Drop every fragmented transfer', all: 'Suspend transport delivery' },
    samples: [
      ['T1','10:02','The session ledger has no corresponding request for these replies.',2,{state:0,all:0},'state',0],
      ['T2','10:03','Backup fragments cover one complete record with no overlaps.',3,{fragments:0,all:0},'valid',3],
      ['T3','10:04','The receiver recorded overlapping fragments with different contents.',1,{consistent:0,fragments:0,all:0},'overlap',0],
      ['T4','10:05','A previously accepted stream range changed without verification.',1,{consistent:0,all:0},'stream',0],
      ['T5','10:07','The established session repeated the identical acknowledged bytes.',2,{all:0},'valid',2],
    ],
  },
  {
    ...lesson('eth-application-range'),
    unit: 'requests',
    choices: { owner: 'Ownership violation', hold: 'Active hold', anonymous: 'Missing identity', routine: 'Permitted request' },
    controls: { access: 'Require identity and object ownership', temporary: 'Enforce the recorded hold interval', permanent: 'Disable every previously held account', students: 'Pause student access' },
    samples: [
      ['A1','10:01','An anonymous session received private student work.',1,{access:0},'anonymous',0],
      ['A2','10:02','A verified student opened a record owned by a different student.',1,{access:0,students:0},'owner',0],
      ['A3','10:04','The verified owner opened their own work before the hold.',2,{permanent:0,students:0},'routine',2],
      ['A4','10:05','The held account received a private response at the start boundary.',1,{temporary:0,permanent:0,students:0},'hold',0],
      ['A5','10:15','A verified owner returned to their work exactly at expiry.',3,{permanent:0,students:0},'routine',3],
    ],
  },
  {
    ...lesson('eth-wireless-range'),
    unit: 'connections',
    choices: { normal: 'Approved roaming', identity: 'Untrusted identity', interference: 'Channel interference' },
    controls: { validate: 'Require a managed radio and a verified certificate', channel: 'Move affected managed clients to the spare channel', fixed: 'Pin clients to WEST only', halt: 'Suspend all wireless service' },
    samples: [
      ['W1','11:02','WEST has a valid identity. Three managed clients connect.',3,{halt:0},'normal',3],
      ['W2','11:03','EAST accepts two roaming clients with a valid school identity.',2,{fixed:0,halt:0},'normal',2],
      ['W3','11:04','A matching network name appears on an unregistered radio with an untrusted identity.',2,{validate:0,fixed:0,halt:0},'identity',0],
      ['W4','11:05','The controller confirms EAST identity. Channel occupancy interrupts four connections.',4,{fixed:0,halt:0},'interference',4],
      ['W5','11:06','A retained session shows the WEST label and a failed certificate check.',1,{validate:0,halt:0},'identity',0],
    ],
    recovery: { W4: 'channel' },
  },
  {
    ...lesson('eth-privilege'),
    unit: 'authorizations',
    choices: { allowed: 'Valid grant', expired: 'Expired grant', inherited: 'Invalid inherited right', excluded: 'Outside scope' },
    controls: { revoke: 'Expire temporary approvals at the deadline', chain: 'Revalidate inherited publishing rights', group: 'Remove all classroom group rights', stop: 'Suspend all grants' },
    samples: [
      ['P1','11:55','The assistant reads two classroom roster entries with a current grant.',2,{group:0,stop:0},'allowed',2],
      ['P2','11:59','The temporary classroom approval is exercised before its deadline.',1,{group:0,stop:0},'allowed',1],
      ['P3','12:00','The delegated approval remains usable at the deadline.',1,{revoke:0,group:0,stop:0},'expired',0],
      ['P4','12:01','Publishing is still authorized using the expired parent grant.',1,{chain:0,group:0,stop:0},'inherited',0],
      ['P5','12:02','A request asks for a finance review without an amendment. No activity is present.',0,{},'excluded',0],
      ['P6','12:03','The assistant reads another roster under the permanent grant.',1,{group:0,stop:0},'allowed',1],
    ],
  },
  {
    ...lesson('eth-persistence'),
    unit: 'events',
    choices: { schedule: 'Unapproved schedule', process: 'Unapproved process', contact: 'Unexpected contact', routine: 'Required operation' },
    controls: { unschedule: 'Retire the DEMO trigger and prevent its next start', contain: 'Stop the current DEMO instance', isolate: 'Deny the unapproved peer', disable: 'Disable every scheduled service' },
    samples: [
      ['J1','13:00','Attendance starts under its approved school schedule.',1,{disable:0},'routine',1],
      ['J2','13:01','The retired DEMO trigger is still registered.',1,{unschedule:0,disable:0},'schedule',0],
      ['J3','13:02','A DEMO instance remains active in the process snapshot.',1,{contain:0},'process',0],
      ['J4','13:03','The network ledger links DEMO to an unapproved peer.',2,{isolate:0},'contact',0],
      ['J5','13:10','The restart record shows a second DEMO launch from the retained trigger.',1,{unschedule:0,disable:0},'schedule',0],
      ['J6','13:11','Attendance submits its first post-restart record.',1,{disable:0},'routine',1],
    ],
  },
  {
    ...lesson('eth-exfiltration'),
    unit: 'KiB',
    choices: { approved: 'Registered traffic', dns: 'DNS exception', icmp: 'Diagnostic exception', https: 'Web exception' },
    controls: { resolver: 'Require the designated school resolver', diagnostic: 'Restrict diagnostic traffic to the approved monitor', register: 'Require a registered web destination', bulk: 'Cap each transfer at 10 KiB' },
    samples: [
      ['D1','14:00','The designated school resolver handled routine lookups.',4,{bulk:10},'approved',4],
      ['D2','14:01','The owner matched an unregistered DNS transfer to a different resolver.',3,{resolver:0,bulk:10},'dns',0],
      ['D3','14:02','The assigned monitor completed its ICMP health checks.',6,{bulk:10},'approved',6],
      ['D4','14:03','The manifest identifies an ICMP record involving an unapproved peer.',2,{diagnostic:0,bulk:10},'icmp',0],
      ['D5','14:04','The contracted HTTPS backup completed its scheduled transfer.',86,{bulk:10},'approved',86],
      ['D6','14:05','The register flags an HTTPS destination. The flow record contains no payload.',7,{register:0,bulk:10},'https',0],
    ],
  },
  {
    ...lesson('eth-availability'),
    capacity: 36, unit: 'requests',
    choices: { priority: 'Required service', excess: 'Above quota', unassigned: 'Unassigned work', starved: 'Capacity loss' },
    controls: { quota: 'Limit background refreshes to four', owners: 'Require an assigned workload owner', uniform: 'Limit every batch to four', suspend: 'Suspend all background refreshes' },
    samples: [
      ['Q1','15:00','A classroom submits its first eight requests.',8,{uniform:4},'priority',8],
      ['Q2','15:01','A background refresher asks for eighteen slots.',18,{quota:4,uniform:4,suspend:0},'excess',4],
      ['Q3','15:02','An unassigned batch arrives before the afternoon class.',10,{owners:0,uniform:4},'unassigned',0],
      ['Q4','15:03','The afternoon class submits eighteen eligible requests after the budget runs out.',18,{uniform:4},'starved',18],
      ['Q5','15:04','Six required health checks arrive with no slots left.',6,{uniform:4},'starved',6],
    ],
  },
];
