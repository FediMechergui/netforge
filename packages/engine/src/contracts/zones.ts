/** SEC-06. Configuration and observable state of the simulated IPv4 transit firewall. */
import type { PortId } from './ids.js';

export const ZONE_PROTOCOLS = ['tcp', 'udp', 'icmp', 'dns', 'http', 'https', 'ssh'] as const;
export type ZoneProtocol = typeof ZONE_PROTOCOLS[number];
export type ZoneAction = 'inspect' | 'pass' | 'drop';
export interface ZoneClass {
  name: string;
  mode: 'match-any' | 'match-all';
  matches: ({protocol: ZoneProtocol} | {acl: string})[];
}
export interface ZoneRule { name: string; action: ZoneAction; log: boolean }
/** Mock application recognition from simulated cleartext HTTP bytes. */
export const WEB_APPS = ['web-read', 'web-change', 'restconf'] as const;
export type WebApp = typeof WEB_APPS[number];
export interface WebRule {
  seq: number;
  action: 'permit' | 'deny';
  application: WebApp | 'any';
  host: string;
  path: string;
}
export interface WebProfile { name: string; rules: WebRule[] }
export interface WebDecision {
  profile: string;
  seq: number | 'implicit';
  application: WebApp | 'unknown';
  method: string;
  host: string;
  path: string;
  action: 'permit' | 'deny';
}
/** NFOS lab sensors evaluate only complete simulated HTTP requests. */
export interface SensorRule {
  seq: number;
  action: 'alert' | 'block';
  method: 'GET' | 'POST' | 'any';
  path: string;
  tag: string;
  threshold?: {count: number; seconds: number};
}
export type SensorMode = 'monitor' | 'inline';
export interface SensorFinding {
  seq: number;
  mode: SensorMode;
  action: SensorRule['action'];
  requested: SensorRule['action'];
  count: number;
  seconds?: number;
}
export interface ZonePair {
  name: string; source: string; destination: string; policy?: string; profile?: string;
  sensor?: SensorMode;
  signatures?: SensorRule[];
}
export interface ZoneConfig {
  zones: string[];
  members: {port: PortId; zone: string}[];
  classes: ZoneClass[];
  policies: {name: string; rules: ZoneRule[]}[];
  pairs: ZonePair[];
  profiles?: WebProfile[];
}

export interface ZoneSession {
  pair: string;
  rule: string;
  source: string;
  destination: string;
  input: PortId;
  output: PortId;
  protocol: 'tcp' | 'udp' | 'icmp';
  src: string;
  dst: string;
  srcPort?: number;
  dstPort?: number;
  echoId?: number;
  pending?: number[];
  phase: 'echo' | 'replied' | 'datagram' | 'syn' | 'syn-ack' | 'established' | 'closing' | 'last-ack';
  firstFin?: 'forward' | 'return';
  opened: number;
  expires: number;
  sent: number;
  returned: number;
  application?: WebDecision;
}
export interface ZoneEvent {
  time: number;
  source: string;
  destination: string;
  src: string;
  dst: string;
  service: string;
  pair: string;
  rule: string;
  action: ZoneAction | 'return';
  reason: string;
  logged: boolean;
  application?: WebDecision;
  sensor?: SensorFinding;
  /** Correlate observations of one client segment even when later packets reuse its port. */
  segment?: {opened: number; srcPort: number; dstPort: number; sequence: number};
}
/** Prepared before translation, applied after outbound NAT and access-list checks succeed. */
export interface ZonePermit {
  event: ZoneEvent;
  key?: string;
  session?: ZoneSession;
}
export interface ZoneState extends ZoneConfig {
  sessions: ZoneSession[];
  recent: ZoneEvent[];
  counters: {inspected: number; returned: number; passed: number; dropped: number; expired: number; closed: number; revoked: number};
}
