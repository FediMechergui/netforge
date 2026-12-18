/** A provider data-plane model with preinstalled bindings. The first array entry is the top of the stack. */
export const PROVIDER_DESTINATION = '10.70.0.7';
export const PROVIDER_IP_BYTES = 500;
export type ProviderCustomer = 'Amber' | 'Teal';
export type ProviderChange = 'normal' | 'new-binding' | 'keep-tunnel' | 'missing-transit' | 'stale-vpn';
export type ProviderNode = 'PE-W' | 'P1' | 'P2' | 'PE-E';
export type ProviderAction = 'push' | 'swap' | 'pop-tunnel' | 'deliver' | 'drop';
export interface ProviderHop {
  at: ProviderNode;
  action: ProviderAction;
  before: readonly number[];
  after: readonly number[];
  next: ProviderNode | ProviderCustomer | null;
  lookup: string;
  note: string;
  /** Bytes passed to the next operation, without link framing. No output on a drop. */
  bytes: number;
}
export interface ProviderPath {
  customer: ProviderCustomer;
  change: ProviderChange;
  destination: string;
  hops: readonly ProviderHop[];
}
const vpn: Record<ProviderCustomer, number> = {Amber: 240, Teal: 360};
const changes: readonly ProviderChange[] = ['normal', 'new-binding', 'keep-tunnel', 'missing-transit', 'stale-vpn'];

/** Apply each lookup to the previous output, stopping at the first missing entry. */
export function traceProvider(customer: ProviderCustomer, change: ProviderChange = 'normal'): ProviderPath {
  if (!Object.hasOwn(vpn, customer) || !changes.includes(change)) throw new Error('Unknown provider service or change.');
  const hops: ProviderHop[] = [];
  const path = {customer, change, destination: PROVIDER_DESTINATION, hops};
  let stack: number[] = [];
  function emit(at: ProviderNode, action: ProviderAction, next: ProviderHop['next'], after: number[], lookup: string, note: string) {
    hops.push({at, action, before: stack, after, next, lookup, note, bytes: next === null ? 0 : PROVIDER_IP_BYTES + 4 * after.length});
    stack = after;
  }
  function discard(at: ProviderNode, why: string) {
    emit(at, 'drop', null, [], 'No local entry for ' + stack[0], why);
    return path;
  }
  const service = change === 'stale-vpn' ? 490 : vpn[customer];
  const transit = change === 'new-binding' ? 219 : 208;
  const php = change !== 'keep-tunnel';
  const one = new Map<number, number>();
  if (change !== 'missing-transit') one.set(104, transit);
  const two = new Map<number, 'pop' | number>([[transit, php ? 'pop' : 312]]);
  const east = new Map<number, ProviderCustomer>([[vpn.Amber, 'Amber'], [vpn.Teal, 'Teal']]);

  emit('PE-W', 'push', 'P1', [104, service], customer + ' VRF · 10.70.0.0/24',
    'Select VPN label ' + service + ' from the customer route. Push transport label 104 above it for the path to PE-E.');
  const swap = one.get(stack[0]!);
  if (swap === undefined) return discard('P1', 'P1 cannot forward the top label. The VPN label below it belongs to PE-E.');
  emit('P1', 'swap', 'P2', [swap, ...stack.slice(1)], stack[0] + ' → ' + swap + ' via P2',
    'Replace the top label with the value P2 expects. The service label stays underneath.');
  const out = two.get(stack[0]!);
  if (out === undefined) return discard('P2', 'P2 has no transport binding for this packet.');
  if (out === 'pop') {
    emit('P2', 'pop-tunnel', 'PE-E', stack.slice(1), stack[0] + ' → pop via PE-E',
      'PE-E requested penultimate hop popping. Remove only the transport label and send the labeled packet to PE-E.');
  } else {
    emit('P2', 'swap', 'PE-E', [out, ...stack.slice(1)], stack[0] + ' → ' + out + ' via PE-E',
      'PE-E advertised an ordinary transport label. P2 swaps the outer label again.');
  }
  if (stack[0] === 312) emit('PE-E', 'pop-tunnel', 'PE-E', stack.slice(1), '312 → local lookup',
    'Remove the transport label here and look up the exposed VPN label on the same router.');
  const vrf = east.get(stack[0]!);
  if (!vrf || stack.length !== 1) return discard('PE-E', 'The transport path worked. The VPN label has no binding here, so there is no authorized customer lookup.');
  emit('PE-E', 'deliver', vrf, [], stack[0] + ' → ' + vrf + ' VRF',
    'Pop the VPN label and look up ' + PROVIDER_DESTINATION + ' in the ' + vrf + ' routing table. Forward the IP packet to ' + vrf + '.');
  return path;
}

export const PROVIDER_IDS = ['push', 'swap', 'pop', 'service', 'transit', 'binding'] as const;
export type ProviderId = typeof PROVIDER_IDS[number];
export interface ProviderStudy {
  id: ProviderId; label: string; title: string; setup: string; question: string;
  a: string; b: string; reasons: readonly string[];
}
export const PROVIDER_STUDIES: readonly ProviderStudy[] = [
  {id:'push', label:'Ingress', title:'One destination, two customers', a:'Amber', b:'Teal',
    setup:'Both customers use the same private prefix. Locate the first label operation on the west edge.',
    question:'Why do the packets leave the first router with different stacks?',
    reasons:['The private destination selects a unique customer globally.', 'The ingress attachment selects a customer route. Both routes use the same tunnel.', 'Each VPN needs a separate physical backbone.']},
  {id:'swap', label:'Transit', title:'The next router changes its binding', a:'Original', b:'New binding',
    setup:'P2 assigns a different incoming label for the same transport path. Find where the two packets first differ.',
    question:'Why does the outgoing stack change there?',
    reasons:['P1 uses the label assigned by its next hop and preserves the VPN label.', 'P1 selects a new customer from the IP address.', 'PE-W must use the same transport label as P2.']},
  {id:'pop', label:'Tunnel exit', title:'Who removes the outer label?', a:'Early pop', b:'At egress',
    setup:'Compare P2 when PE-E requests penultimate hop popping and when it advertises an ordinary label.',
    question:'At P2, what changes for the first packet?',
    reasons:['P2 delivers plain IP directly to the customer.', 'P2 replaces both labels to choose a new service.', 'P2 removes the tunnel label. PE-E still needs the VPN label.']},
  {id:'service', label:'Delivery', title:'Overlapping customer routes', a:'Teal', b:'Amber',
    setup:'Follow both packets to the operation that chooses a customer routing table at PE-E.',
    question:'How can the same destination reach two different sites?',
    reasons:['The transport label encodes the customer at every hop.', 'At PE-E the VPN labels select separate routing tables with overlapping addresses.', 'The customers share one routing table and use different packet sizes.']},
  {id:'transit', label:'Core fault', title:'A missing transit entry', a:'Entry lost', b:'Restored',
    setup:'A change removes one entry from a provider router. Find the first failed lookup.',
    question:'Why can the first packet go no farther?',
    reasons:['The transit router cannot resolve the top label, even though a VPN label is present.', 'The destination stopped advertising its local network.', 'Penultimate hop popping removed both labels.']},
  {id:'binding', label:'VPN fault', title:'A stale customer label', a:'Old route', b:'Refreshed',
    setup:'PE-W still has an old VPN binding. Locate the router that first rejects that packet.',
    question:'Why does a working transport path still lose the packet?',
    reasons:['The last transit router must know every customer address.', 'P1 needs to replace the inner label.', 'PE-E has no entry for the old VPN label and cannot select the customer table.']},
];

export function providerPair(id: ProviderId) {
  const trace = (change: ProviderChange = 'normal', customer: ProviderCustomer = 'Amber') => traceProvider(customer, change);
  switch (id) {
    case 'push': return [trace(), trace('normal', 'Teal')] as const;
    case 'swap': return [trace(), trace('new-binding')] as const;
    case 'pop': return [trace(), trace('keep-tunnel')] as const;
    case 'service': return [trace('normal', 'Teal'), trace()] as const;
    case 'transit': return [trace('missing-transit'), trace()] as const;
    case 'binding': return [trace('stale-vpn'), trace()] as const;
    default: throw new Error('Unknown provider case.');
  }
}
export function providerOutput(hop: ProviderHop): string {
  return hop.action === 'drop' ? 'DROP' : hop.after.length ? hop.after.join('/') : 'IP';
}

export interface ProviderAnswer {
  id: ProviderId;
  step: number;
  output: string;
  reason: number;
  evidence: readonly [ProviderHop, ProviderHop];
}
export interface ProviderReport {
  format: 'netforge.provider/1';
  author: string;
  at: number;
  answers: ProviderAnswer[];
  sha256: string;
}
export interface ProviderView {runs: ProviderId[]; report?: ProviderReport; warning?: string}
