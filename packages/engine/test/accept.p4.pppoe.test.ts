import { describe, expect, it } from 'vitest';
import { PPPOE_CODE, PPPOE_DISCOVERY, PPPOE_MTU, PPPOE_SESSION } from '../src/core/pppoe.js';
import type { LayerSpec } from '../src/contracts/pdu.js';
import { SEC } from '../src/contracts/time.js';
import { decodeLayers, encodeLayers } from '../src/pdu/codecs/registry.js';
import { pppoeDiscoveryCodec as discovery, pppoeSessionCodec as session } from '../src/pdu/codecs/pppoe.js';
import { AccessDiscovery, DialerDiscovery, type DiscoveryAction } from '../src/protocols/pppoe/discovery.js';

const client = '02:00:aa:00:11:01', ac = '02:00:aa:00:11:02', other = '02:00:aa:00:11:03';
const {PADI, PADO, PADR, PADS, PADT} = PPPOE_CODE;
const empty = new Uint8Array();
const tagged = {hostUniq:new Uint8Array([1,2,3,4]), relayId:new Uint8Array([3,2,1])};
const eth = {proto:'ethernet',fields:{src:client,dst:ac}};

function deliver(src: string, actions: DiscoveryAction[]) {
  const send = actions.find(a => a.kind === 'send');
  if (!send || send.kind !== 'send') throw new Error('Missing discovery frame');
  const bytes = encodeLayers([{proto:'ethernet',fields:{src,dst:send.dst}}, {proto:'pppoe-discovery',fields:send.fields}]);
  const [ethernet, packet] = decodeLayers(bytes);
  expect(ethernet?.fields).toMatchObject({type:PPPOE_DISCOVERY, fcsValid:true});
  expect(packet?.error).toBeUndefined();
  expect(packet?.proto).toBe('pppoe-discovery');
  return {src, dst:send.dst, fields:packet!.fields};
}

function pair(service = 'school') {
  let unique = 0, sessionId = 0;
  const dialer = new DialerDiscovery('Dialer2', client, service, () => ++unique);
  const server = new AccessDiscovery(ac, 'Café', 'school', ['Virtual-Access1'], () => ++sessionId);
  return {dialer, server};
}

describe('PPPoE discovery and session framing', () => {
  it('limits the tag reader to the length field even when Ethernet added padding', () => {
    for (const fields of [
      {code:PADI, serviceName:'', ...tagged},
      {code:PADO, acName:'Café', serviceName:'school', acCookie:new Uint8Array([9]), ...tagged},
      {code:PADR, serviceName:'school', ...tagged},
      {code:PADS, sessionId:32, serviceName:'school', ...tagged},
      {code:PADS, sessionId:0, serviceError:'Unavailable', ...tagged},
      {code:PADT, sessionId:32},
    ] as LayerSpec['fields'][]) {
      const bytes = discovery.encode(fields, empty);
      const padded = new Uint8Array(bytes.length + 46).fill(0xff);
      padded.set(bytes, 14);
      const decoded = discovery.decode(padded, 14, padded.length-14);
      expect(decoded.error).toBeUndefined();
      expect(decoded.length).toBe(bytes.length);
      expect(decoded.fields).toMatchObject(fields);
      for (let cut = 0; cut < bytes.length; cut++) expect(discovery.decode(padded, 14, cut).error).toBeDefined();
    }
  });

  it('rejects malformed headers, missing service or concentrator tags and oversized PADI frames', () => {
    for (const f of [{code:PADI},{code:PADO,serviceName:''},{code:PADI,serviceName:'',sessionId:1},
      {code:PADS,serviceName:''},{code:PADT,sessionId:0},{code:PADR,sessionId:65535,serviceName:''}] as LayerSpec['fields'][]) {
      expect(() => discovery.encode(f, empty)).toThrow();
    }
    const max = {code:PADI,serviceName:'x'.repeat(1474)};
    expect(discovery.encode(max, empty)).toHaveLength(1484);
    expect(() => discovery.encode({...max,serviceName:max.serviceName+'x'}, empty)).toThrow();
    const bad = discovery.encode({code:PADI,serviceName:''}, empty);
    bad[9] = 2;
    expect(discovery.decode(bad,0,bad.length).error).toMatch(/length/i);
    bad[0] = 0x12;
    expect(discovery.decode(bad,0,bad.length).error).toMatch(/version/i);
  });

  it('encapsulates control and IPv4 packets without a serial PPP header or second frame checksum', () => {
    const link = {proto:'pppoe-session',fields:{sessionId:211}};
    const packets: LayerSpec[][] = [
      [{proto:'lcp',fields:{code:1,id:1,mru:1492,magic:208}}],
      [{proto:'ipcp',fields:{code:3,id:3,ipAddress:'10.42.32.2'}}],
      [{proto:'ipv4',fields:{src:'10.42.32.2',dst:'10.42.32.1',protocol:1}},
        {proto:'icmpv4',fields:{type:8,code:0,id:100,seq:1}}, {proto:'payload',fields:{data:new Uint8Array(1464)}}],
    ];
    for (const packet of packets) {
      const specs = [eth,link,...packet];
      const bytes = encodeLayers(specs), layers = decodeLayers(bytes);
      expect(layers[0]?.fields).toMatchObject({type:PPPOE_SESSION,fcsValid:true});
      expect(layers[1]).toMatchObject({headerLength:8, fields:{sessionId:211}});
      expect(layers.map(l => l.proto)).toEqual(specs.map(l => l.proto));
      expect(layers.every(l => !l.error)).toBe(true);
      expect(encodeLayers(layers.map(({proto,fields}) => ({proto, fields:{...fields}})))).toEqual(bytes);
      if (packet[0]!.proto === 'ipv4') expect(bytes).toHaveLength(1518);
    }
    const fields = {sessionId:22, protocol:0x21};
    expect(() => session.encode(fields, new Uint8Array(PPPOE_MTU+1))).toThrow(/MTU/);
    for (const sessionId of [0,65535]) expect(() => session.encode({...fields,sessionId},empty)).toThrow();
    const frame = session.encode(fields,new Uint8Array(PPPOE_MTU));
    expect(session.decode(frame,0,1499).error).toBe('partial');
  });
});

describe('Subscriber and access concentrator discovery', () => {
  it('binds one circuit, handles a lost confirmation and rejects stray peers and exhausted capacity', () => {
    const {dialer,server} = pair();
    const padi = deliver(client,dialer.start());
    const pado = deliver(ac,server.receive(padi));
    expect(server.sessions.size).toBe(0);
    expect(dialer.receive({...pado,fields:{...pado.fields,hostUniq:empty}})).toEqual([]);
    const padr = deliver(client,dialer.receive(pado));
    const pads = deliver(ac,server.receive(padr));
    expect(dialer.receive({...pads,src:other})).toEqual([]);
    const retry = deliver(client,dialer.timeout());
    const answers = server.receive(retry);
    expect(answers).toHaveLength(1);
    expect(deliver(ac,answers)).toEqual(pads);
    expect(deliver(ac,server.receive({...retry,src:other})).fields).toMatchObject({sessionId:0,systemError:'No free access circuit'});
    expect(dialer.receive(pads)[1]).toMatchObject({kind:'open',binding:{sessionId:1,iface:'Dialer2'}});
    expect(dialer.binding?.sessionId).toBe(server.sessions.get(client)?.sessionId);
    expect(dialer.timeout()).toEqual([]);
    const end = deliver(client,dialer.stop(true));
    expect(server.receive({...end,src:other})).toEqual([]);
    expect(server.receive(end)).toMatchObject([{kind:'close'}]);
    expect(server.sessions.size).toBe(0);
    const newOffer = deliver(ac,server.receive(deliver(client,dialer.start())));
    const next = deliver(ac,server.receive(deliver(client,dialer.receive(newOffer))));
    dialer.receive(next);
    expect(dialer.binding?.sessionId).toBe(2);
    expect(server.receive(end)).toEqual([]);
    const stop = deliver(ac,server.stop(true));
    expect(dialer.receive({...stop,src:other})).toEqual([]);
    expect(dialer.receive(stop)[1]?.kind).toBe('close');
    expect(dialer.binding).toBeUndefined();
  });

  it('backs off on a missing service and restarts discovery at most once after a missing confirmation', () => {
    const {dialer,server} = pair('missing');
    let pending = dialer.start();
    for (const delay of [SEC,2*SEC,4*SEC]) {
      expect(server.receive(deliver(client,pending))).toEqual([]);
      expect(pending).toContainEqual({kind:'retry',delay});
      pending = dialer.timeout();
    }
    expect(dialer.state).toBe('failed');
    expect(dialer.sent).toBe(3);
    expect(dialer.timeout()).toEqual([]);
    const another = pair();
    let search = another.dialer.start();
    for (let i = 0; i < 2; i++) {
      const offer = deliver(ac,another.server.receive(deliver(client,search)));
      const request = deliver(client,another.dialer.receive(offer));
      expect(request.fields.code).toBe(PADR);
      another.dialer.timeout();
      another.dialer.timeout();
      search = another.dialer.timeout();
      expect(another.dialer.receive(offer)).toEqual([]);
    }
    expect(another.dialer.state).toBe('failed');
    expect(another.dialer.sent).toBe(8);
  });
});
