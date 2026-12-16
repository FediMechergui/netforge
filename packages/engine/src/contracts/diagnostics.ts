import type { SimTime } from './time.js';
import type { DebugEvent, DropRule } from './process.js';
import type { Pdu } from './pdu.js';

export type PacketCondition = { source?: string; destination?: string; ingress?: string };
export interface PacketStep {
  at: SimTime;
  stage: 'receive' | 'route' | 'filter' | 'translate' | 'drop' | 'transmit' | 'deliver';
  detail: string;
  port?: string;
  prefix?: string;
  nextHop?: string;
  reason?: string;
  list?: string;
  sequence?: number | string;
  ttl?: number;
}
export interface PacketPath {
  number: number;
  pdu: number;
  parent?: number;
  triggeredBy?: number;
  source: string;
  destination: string;
  protocol: number;
  icmpType?: number;
  condition: PacketCondition;
  steps: PacketStep[];
  truncated?: boolean;
}
export interface ShowSample {
  command: string;
  at: SimTime;
  lines: string[];
  winner?: { prefix: string; nextHop?: string; iface?: string; discard: boolean };
}
export interface ShowComparison {
  before: ShowSample;
  after?: ShowSample;
  removed: string[];
  added: string[];
}
export interface DiagnosticsView {
  condition: PacketCondition;
  active: boolean;
  limit: number;
  evicted: number;
  paths: PacketPath[];
  comparisons: ShowComparison[];
}
export interface DiagnosticsStore {
  readonly active: boolean;
  reset(): void;
  clear(): void;
  filter(condition?: PacketCondition): string | undefined;
  resize(limit: number): string | undefined;
  start(): string | undefined;
  stop(): void;
  observe(pdu: Pdu, step: PacketStep, rule?: DropRule): void;
  debug(event: DebugEvent): void;
  permits(event: DebugEvent): boolean;
  sample(sample: ShowSample, compare: boolean): ShowComparison | string;
  view(): DiagnosticsView | undefined;
}
