/** P4 endpoint fixtures and deterministic security state. No host operating-system handles are represented. */
import type {SimTime} from './time.js';
import type {RangeCheckpoint,RangeDefinition} from './security-range.js';

export type EndpointOs = 'linux' | 'windows';
export type EndpointRight = 'read' | 'write' | 'execute';
export type EndpointAccessModel = 'dac' | 'mac' | 'rbac' | 'abac';
export interface EndpointUser {
  id: string;
  name: string;
  groups: readonly string[];
  roles: readonly string[];
  clearance: number;
  administrator: boolean;
  disabled: boolean;
  attributes: Readonly<Record<string,string>>;
}
export interface EndpointAce {
  principal: string;
  allow: readonly EndpointRight[];
  deny: readonly EndpointRight[];
}
export interface EndpointFile {
  path: string;
  kind: 'file' | 'directory';
  owner: string;
  group: string;
  mode: number;
  classification: number;
  content: string;
  acl: readonly EndpointAce[];
  /** An authored indicator used by the simulated protection service, never an executable malware payload. */
  threat?: string;
  quarantined: boolean;
}
export interface EndpointRoleRule { role: string; prefix: string; rights: readonly EndpointRight[] }
export interface EndpointAttributeRule {
  id: string;
  prefix: string;
  rights: readonly EndpointRight[];
  attributes: Readonly<Record<string,string>>;
  /** UTC-like hours in the simulated day; start > end spans midnight. Equal hours means all day. */
  hours?: readonly [number,number];
}
export interface EndpointFirewallRule {
  id: string;
  direction: 'in' | 'out';
  protocol: 'tcp' | 'udp' | 'icmp' | 'any';
  remote: string;
  localPort?: number;
  remotePort?: number;
  action: 'allow' | 'deny';
}
export interface EndpointPolicy {
  accessModels: readonly EndpointAccessModel[];
  roleRules: readonly EndpointRoleRule[];
  attributeRules: readonly EndpointAttributeRule[];
  applicationAllowlist: {enabled: boolean; paths: readonly string[]};
  firewall: {enabled: boolean; defaultIn: 'allow' | 'deny'; defaultOut: 'allow' | 'deny'; rules: readonly EndpointFirewallRule[]};
  protection: {enabled: boolean; quarantineOnExecute: boolean};
}
export interface EndpointService {
  id: string;
  executable: string;
  user: string;
  arguments: readonly string[];
  enabled: boolean;
  listen?: {protocol: 'tcp' | 'udp'; port: number};
}
export interface EndpointScheduledJob {
  id: string;
  user: string;
  executable: string;
  arguments: readonly string[];
  at: SimTime;
  interval: SimTime;
  runs: number;
  enabled: boolean;
}
export interface EndpointFixture {
  format: 'netforge.endpoint/1';
  os: EndpointOs;
  hostname: string;
  users: readonly EndpointUser[];
  groups: readonly string[];
  files: readonly EndpointFile[];
  policy: EndpointPolicy;
  services: readonly EndpointService[];
  jobs: readonly EndpointScheduledJob[];
}
export interface EndpointProcess {
  pid: number;
  parent: number | null;
  user: string;
  executable: string;
  arguments: readonly string[];
  startedAt: SimTime;
  endedAt?: SimTime;
  state: 'running' | 'exited' | 'killed' | 'quarantined';
  service?: string;
}
export interface EndpointSocket {
  id: number;
  pid: number;
  protocol: 'tcp' | 'udp';
  localPort: number;
  remote?: {address: string; port: number};
  state: 'listening' | 'requested' | 'established';
}
export interface EndpointEvent {
  sequence: number;
  at: SimTime;
  actor: string;
  action: string;
  target: string;
  outcome: 'allowed' | 'denied' | 'observed';
  reason: string;
}
export type IncidentState = 'open' | 'investigating' | 'escalated' | 'resolved' | 'benign';
export interface IncidentReview {
  at: SimTime;
  state: IncidentState;
  confidence: 'low' | 'medium' | 'high';
  finding: string;
  note: string;
  ids: readonly string[];
}
export interface EndpointIncident {
  id: string;
  owner: string;
  log: string;
  sha256: string;
  history: readonly IncidentReview[];
}
export interface EndpointView {
  at: SimTime;
  powered: boolean;
  fixture: EndpointFixture;
  processes: readonly EndpointProcess[];
  sockets: readonly EndpointSocket[];
  events: readonly EndpointEvent[];
  droppedEvents: number;
  incidents?: readonly EndpointIncident[];
  pendingJobs: readonly {id: string; nextAt: SimTime; remaining: number}[];
}
export interface EndpointCheckpoint extends EndpointView {
  format: 'netforge.endpoint-state/1';
  nextPid: number;
  nextSocket: number;
  nextSequence: number;
}
export type EndpointResult<T> = {ok: true; value: T} | {ok: false; reason: string};

export type PersistedEndpoint = EndpointFixture | EndpointCheckpoint;
export interface TopologySecurity {
  /** Absolute simulator clock. Other network protocols restart at this time when a topology is reopened. */
  at:SimTime;
  range?:RangeDefinition|RangeCheckpoint;
}
/** The platform supplies actor identity; clients must never choose a different classroom actor here. */
export type SecurityCommand =
  | {kind:'endpoint-command';device:string;principal:string;command:string;cwd?:string}
  | {kind:'range.accept';actor:string;version:number;confirmation:boolean}
  | {kind:'range.start';actor:string;family:string;source:string;target:string;input:unknown}
  | {kind:'range.cancel';actor:string;action:number}
  | {kind:'range.pause';actor:string;paused:boolean};
export interface SecurityCommandResult {ok:boolean;reason?:string;output?:string;action?:number;cwd?:string}
