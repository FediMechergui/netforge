/** Bounded, single-destination teaching model. Tables stand in for protocol sessions. */
export type OverlayMode = 'overlay' | 'fabric';
export type OverlayProtocol = 'EVPN' | 'LISP' | 'SD-Access';
export type OverlayNetwork = 'Studio' | 'Press';
export interface OverlayInputs {
  protocol: OverlayProtocol;
  network?: OverlayNetwork;
  moved?: boolean;
  stale?: boolean;
  missingSegment?: boolean;
  routeDown?: boolean;
  unregistered?: boolean;
  guest?: boolean;
  external?: boolean;
}
export interface OverlayPacket {
  inner: string;
  from: string;
  to: string;
  udp: number;
  tunnel: 'LISP' | 'VXLAN';
  vni?: number;
  sgt?: number;
}
export type OverlayAction = 'register' | 'resolve' | 'encapsulate' | 'forward' | 'decapsulate' | 'policy' | 'handoff' | 'deliver';
export interface OverlayStep {
  action: OverlayAction;
  plane: 'Control' | 'Data' | 'Policy';
  from: 'directory' | 'ingress' | 'core' | 'egress';
  to: OverlayStep['from'];
  title: string;
  detail: string;
  /** The table result or header field inspected at this step. */
  field: string;
  value: string;
  packet?: OverlayPacket;
}
export interface OverlayTrace {
  network: OverlayNetwork;
  destination: string;
  protocol: OverlayProtocol;
  nodes: Record<OverlayStep['from'], string>;
  steps: OverlayStep[];
}
const west = '192.0.2.11', east = '192.0.2.22', north = '192.0.2.33', border = '192.0.2.44';
const local = '10.64.0.8', outside = '198.51.100.8', mac = '02:64:00:00:00:08';
const segments = {Studio: 5101, Press: 5202};
const groups = {editor: 14, visitor: 27, printer: 36};

export function traceOverlay(input: OverlayInputs): OverlayTrace {
  const {protocol, network = 'Studio'} = input;
  const fabric = protocol === 'SD-Access', evpn = protocol === 'EVPN';
  if ((!evpn && !fabric && protocol !== 'LISP') || !Object.hasOwn(segments, network))
    throw new Error('Unknown overlay protocol or network.');
  const external = fabric && input.external;
  const destination = external ? outside : local;
  const attachment = external ? border : input.moved ? north : east;
  const source = input.guest ? groups.visitor : groups.editor;
  const vni = fabric ? 8100 : segments[network];
  const steps: OverlayStep[] = [];
  const path: OverlayTrace = {network, destination, protocol, steps, nodes:{
    ingress: evpn ? 'VTEP W' : fabric ? 'Edge W' : 'ITR W',
    directory: evpn ? 'EVPN RIB' : fabric ? 'Control node' : 'Map system',
    core: 'Underlay', egress: external ? 'Border' : fabric ? 'Edge E' : 'East',
  }};
  // The EVPN RIB holds a type 2 MAC/IP route in each independent bridge domain.
  // LISP cases use one host mapping. The external fabric case uses a known prefix.
  const prefix = external ? '198.51.100.0/24' : destination + '/32';
  const routes = new Map([[segments.Studio + '/' + mac, attachment], [segments.Press + '/' + mac, attachment]]);
  const directory = new Map<string, string>();
  if (!evpn && !input.unregistered) directory.set(prefix, attachment);
  if (fabric) {
    steps.push({action:'register', plane:'Control', from:'egress', to:'directory',
      title:external ? 'Advertise a known network' : 'Register the endpoint',
      field:'Registered RLOC', value:directory.get(prefix) ?? 'NONE',
      detail:input.unregistered ? 'The control node did not receive the registration for ' + prefix + '.'
        : path.nodes.egress + ' registers ' + prefix + ' with locator ' + attachment + ' in the campus virtual network.'});
  }
  const cache = !evpn && input.stale ? new Map([[prefix, east]]) : new Map<string, string>();
  const hit = cache.get(prefix);
  const locator = evpn ? routes.get(vni + '/' + mac) : hit ?? directory.get(prefix);
  const nodes = path.nodes;
  if (locator) {
    const suffix = locator === north ? ' N' : ' E';
    nodes.egress = external ? 'Border' : (evpn ? 'VTEP' : fabric ? 'Edge' : 'ETR') + suffix;
  }
  steps.push({action:'resolve', plane:'Control', from:hit ? 'ingress' : 'directory', to:'ingress',
    title:evpn ? 'Import a type 2 route' : hit ? 'Read the map cache' : 'Resolve the destination',
    field:evpn ? 'Remote VTEP' : 'RLOC', value:locator ?? 'DROP',
    detail:evpn ? 'The ' + network + ' bridge table for VNI ' + vni + ' uses the EVPN MAC/IP advertisement for ' + mac + '.'
      : hit ? 'The ingress cache still maps ' + prefix + ' to the east site. No new Map-Request is sent.'
      : locator ? 'A Map-Request for ' + destination + ' returns a Map-Reply for ' + prefix + '. Cache the locator at ingress.'
      : 'No registered mapping covers ' + destination + '. There is no fallback in this virtual network. Stop before encapsulation.'});
  if (!locator) return path;
  const packet: OverlayPacket = {inner:destination, from:west, to:locator,
    udp:evpn || fabric ? 4789 : 4341, tunnel:evpn || fabric ? 'VXLAN' : 'LISP',
    ...((evpn || fabric) && {vni}), ...(fabric && {sgt:source})};
  steps.push({action:'encapsulate', plane:'Data', from:'ingress', to:'core', packet,
    title:'Build the ' + packet.tunnel + ' header', field:evpn ? 'Layer 2 VNI' : 'Destination UDP', value:String(evpn ? vni : packet.udp),
    detail:evpn ? 'Wrap the Ethernet frame for ' + mac + ' in VXLAN. The outer IP destination is the remote tunnel endpoint.'
      : fabric ? 'Ingress selects the routed VN and adds source group ' + source + ' to the fabric VXLAN header. The inner destination stays intact.'
      : 'The ingress tunnel router keeps the endpoint ID inside the packet and addresses the outer header to its current cache entry.'});
  const underlay = new Set([east, north, border]);
  if (input.routeDown) underlay.delete(packet.to);
  const reachable = underlay.has(packet.to);
  steps.push({action:'forward', plane:'Data', from:'core', to:reachable ? 'egress' : 'core', packet,
    title:reachable ? 'Route the outer packet' : 'Outer route missing', field:'Underlay destination',
    value:reachable ? packet.to : 'DROP', detail:reachable ? 'Transit routers look up ' + packet.to + '. They need no route to the inner destination.'
      : 'Transit has no route to ' + packet.to + '. The ingress mapping alone cannot carry the packet across the underlay.'});
  if (!reachable) return path;
  const accepted = new Map<number, string>(fabric ? [[8100, 'Campus']] : [[5101,'Studio'], [5202,'Press']]);
  if (input.missingSegment) accepted.delete(vni);
  const scope = packet.vni === undefined ? 'Site' : accepted.get(packet.vni);
  steps.push({action:'decapsulate', plane:'Data', from:'egress', to:'egress', packet,
    title:scope ? 'Remove the tunnel header' : 'Unknown segment', field:'Local context', value:scope ?? 'DROP',
    detail:scope ? nodes.egress + ' accepts the packet and selects the ' + scope + ' table for ' + destination + '.'
      : 'This VTEP has no entry for VNI ' + packet.vni + '. Another tenant with the same address cannot receive this frame.'});
  if (!scope) return path;
  if (external) {
    steps.push({action:'handoff', plane:'Data', from:'egress', to:'egress', title:'Leave the fabric', field:'Next hop', value:'203.0.113.1',
      detail:'The border uses its Campus routing table to forward native IP toward the external router for ' + prefix + '.'});
    return path;
  }
  if (fabric) {
    const policy = new Map([['14/36','ALLOW'], ['27/36','DROP']]);
    const verdict = policy.get(packet.sgt + '/' + groups.printer) ?? 'DROP';
    steps.push({action:'policy', plane:'Policy', from:'egress', to:'egress', title:'Check the group policy', field:'Decision', value:verdict,
      detail:'The destination edge matches source group ' + source + ' (' + (input.guest ? 'Visitor' : 'Editor') +
        ') to local group 36 (Printer). The policy permits editors and denies visitors.'});
    if (verdict === 'DROP') return path;
  }
  const present = packet.to === attachment;
  steps.push({action:'deliver', plane:'Data', from:'egress', to:'egress', title:present ? 'Deliver locally' : 'Endpoint moved',
    field:'Local endpoint', value:present ? destination : 'DROP',
    detail:present ? nodes.egress + ' can reach the requested host in this context.'
      : 'The endpoint is now behind ' + attachment + '. The former site has no forwarding entry for it.'});
  return path;
}

export interface OverlayCase {
  id: string;
  label: string;
  title: string;
  setup: string;
  reference: string;
  change: string;
  before: OverlayInputs;
  after: OverlayInputs;
  question: string;
  reasons: readonly string[];
  hint: string;
}
const evpn = {protocol:'EVPN'} as const;
const campus = {protocol:'SD-Access'} as const;
export const OVERLAY_LABS = {
  overlay: {name:'encor-overlay-model', title:'Follow a tenant through an overlay', label:'Overlay explorer'},
  fabric: {name:'encor-fabric-model', title:'Find the decision in a campus fabric', label:'Fabric explorer'},
} as const;
export const OVERLAY_CASES: Record<OverlayMode, readonly OverlayCase[]> = {
  overlay: [
    {id:'mapping', label:'EVPN route', title:'The printer moves north',
      setup:'Move a printer to another leaf and import the new EVPN route. Record the remote VTEP at the route lookup.',
      reference:'East leaf', change:'North leaf', before:evpn, after:{...evpn, moved:true},
      question:'What tells the west leaf where to tunnel the frame?',
      reasons:['The printer IP becomes the outer destination.', 'The type 2 route associates the MAC with the new VTEP.', 'The VNI changes whenever a device moves.'],
      hint:'Compare the next hop in the two type 2 lookups. The destination MAC stays the same.'},
    {id:'segment', label:'Tenant ID', title:'Two printers have the same address',
      setup:'Change the source attachment from Studio to Press. Record the VNI as the ingress wraps the frame.',
      reference:'Studio', change:'Press', before:evpn, after:{...evpn, network:'Press'},
      question:'How can both tenants use the same MAC and IP on this path?',
      reasons:['The UDP port distinguishes the tenants.', 'The remote VTEP must have one IP per tenant.', 'The ingress selects a separate bridge domain and encodes its VNI.'],
      hint:'Compare the two VXLAN headers at encapsulation. Which field selects the bridge domain at egress?'},
    {id:'isolation', label:'Isolation', title:'A segment disappears at the far end',
      setup:'Remove Studio from the receiving VTEP. Leave Press active and record the first failed lookup.',
      reference:'Both tenants', change:'Press only', before:evpn, after:{...evpn, missingSegment:true},
      question:'Why does the other printer receive nothing?',
      reasons:['The receiving VTEP cannot bind this VNI to a local segment.', 'Transit needs a route to the printer MAC.', 'The EVPN next hop has changed.'],
      hint:'Follow the outer packet to the receiving VTEP. Check the incoming VNI before looking at the printer address.'},
    {id:'mobility', label:'LISP move', title:'Keep the ID and refresh the locator',
      setup:'The host moved north. Refresh an old east mapping and record the returned RLOC at the ingress lookup.',
      reference:'Stale cache', change:'Fresh reply', before:{protocol:'LISP', moved:true, stale:true}, after:{protocol:'LISP', moved:true},
      question:'Why does the refreshed path reach the host?',
      reasons:['The host gets a new endpoint ID.', 'A new locator replaces the old cache entry for the same endpoint ID.', 'The mapping system forwards the payload.'],
      hint:'The old site can receive tunnel traffic but has lost the host. Compare the cached location with the Map-Reply.'},
    {id:'underlay', label:'Underlay', title:'The locator is known but unreachable',
      setup:'Keep the LISP mapping and withdraw the transit route to its locator. Record the first failed lookup.',
      reference:'Route present', change:'Route lost', before:{protocol:'LISP'}, after:{protocol:'LISP', routeDown:true},
      question:'Which repair restores this path?',
      reasons:['Replace the endpoint ID.', 'Move encapsulation to the mapping system.', 'Restore underlay reachability to the destination locator.'],
      hint:'A Map-Reply still arrives. Check the routing decision after encapsulation.'},
  ],
  fabric: [
    {id:'registration', label:'Registration', title:'A new printer joins the campus',
      setup:'Enable registration on the destination edge. Record the locator stored by the control node at registration.',
      reference:'Silent edge', change:'Register', before:{...campus, unregistered:true}, after:campus,
      question:'How does the control node learn the printer location?',
      reasons:['The attachment edge sends a Map-Register for the endpoint.', 'The border copies every data frame to the control node.', 'The policy server assigns a tunnel to the printer.'],
      hint:'Select the exchange from the destination edge toward the control node, before the west edge queries it.'},
    {id:'transport', label:'Data path', title:'Watch the first user packet',
      setup:'Restore the route through transit. Record the destination UDP port when the west edge encapsulates the packet.',
      reference:'Route lost', change:'Route restored', before:{...campus, routeDown:true}, after:campus,
      question:'What carries the user traffic across this campus?',
      reasons:['A Map-Request carrying the print job.', 'A native LISP data tunnel between control nodes.', 'VXLAN between edges, using the locator learned through LISP.'],
      hint:'Find the first step with an outer IP header. Read the destination port for that tunnel.'},
    {id:'groups', label:'Access policy', title:'A visitor tries to print',
      setup:'Keep the same virtual network and path. Change the source group from Editor to Visitor. Record the policy decision.',
      reference:'Editor', change:'Visitor', before:campus, after:{...campus, guest:true},
      question:'Why do only the editor’s jobs reach the printer?',
      reasons:['Visitors use a different virtual network.', 'The destination edge checks the carried source tag against the printer group.', 'The visitor has no route to the destination edge.'],
      hint:'Compare the source group tags in both headers and check the destination edge after decapsulation.'},
    {id:'border', label:'Border', title:'Reach an external print service',
      setup:'Select the known external prefix. Record the next hop at the native IP handoff.',
      reference:'On campus', change:'External', before:campus, after:{...campus, external:true},
      question:'Which role passes this packet out of the fabric?',
      reasons:['The border decapsulates and routes to its external neighbor.', 'The control node translates the source address.', 'The transit router removes the fabric header.'],
      hint:'Keep going after the border removes VXLAN. Record the IP next hop outside the tunnel.'},
    {id:'outage', label:'Missing map', title:'The printer vanishes from the directory',
      setup:'Suppress registration and start with an empty map cache. Record where forwarding first stops.',
      reference:'Registered', change:'No registration', before:campus, after:{...campus, unregistered:true},
      question:'What explains the absence of a VXLAN packet?',
      reasons:['The destination policy rejects this group.', 'The underlay discarded the tunnel packet.', 'The control node has no matching entry and this VN has no fallback.'],
      hint:'The registration field can be empty. Find the subsequent lookup that must succeed for ingress to build a tunnel.'},
  ],
};

export interface OverlayAnswer {
  id: string;
  step: number;
  output: string;
  reason: number;
  evidence: OverlayStep;
}
export interface OverlayReport {
  format: 'netforge.overlay/1';
  mode: OverlayMode;
  author: string;
  at: number;
  answers: OverlayAnswer[];
  sha256: string;
}
export interface OverlayView {runs: string[]; report?: OverlayReport; warning?: string}
export function validOverlayValue(value: string): boolean {
  return /^(?:[A-Z]{2,12}|[1-9]\d{0,7})$/.test(value) ||
    (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(value) && value.split('.').every(n => Number(n) <= 255 && String(Number(n)) === n));
}
