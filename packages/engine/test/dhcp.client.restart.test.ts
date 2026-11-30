import { describe, expect, it } from 'vitest';
import { SEC } from '../src/contracts/time.js';
import { createDhcpClient } from '../src/protocols/dhcp-client.js';
import { createDhcpServer } from '../src/protocols/dhcp-server.js';
import { createUdp } from '../src/protocols/udp.js';
import { BOOT_NS, createWorld6 } from './ip6.harness.js';

const PC = 'GigabitEthernet0';
const G0 = 'GigabitEthernet0/0';
function world() {
  const w = createWorld6({ seed: 35, extra: { udp: createUdp, 'dhcp-client': createDhcpClient, 'dhcp-server': createDhcpServer } });
  w.add('pc1', 'pc');
  w.add('r1', 'router');
  w.link({ device: 'pc1', port: PC }, { device: 'r1', port: G0 });
  w.runFor(BOOT_NS);
  w.iface('r1', G0, 'ip address 192.168.1.1 255.255.255.0', 'no shutdown');
  w.global('r1', 'ip dhcp pool LAN');
  w.dev('r1').applyConfigLine([['ip', 'dhcp', 'pool', 'LAN']], ['network', '192.168.1.0', '255.255.255.0'], false);
  w.iface('pc1', PC, 'ip address dhcp');
  w.runFor(5 * SEC);
  return w;
}

describe('DHCP restart after discovery changes the voice VLAN', () => {
  it('unbinds the old lease and runs a fresh DORA with a different transaction ID', () => {
    const w = world();
    expect(w.dev('pc1').port(PC)!.l3.ipv4?.address).toMatch(/^192\.168\.1\./);
    const first = w.sentBy('pc1').find((p) => p.meta.tag === 'dhcp-discover')!;
    w.iface('r1', G0, 'ip address 10.20.0.1 255.255.255.0');
    w.dev('r1').applyConfigLine([['ip', 'dhcp', 'pool', 'LAN']], ['network', '10.20.0.0', '255.255.255.0'], false);
    w.act('pc1', 'cdp', [{ type: 'request', to: 'dhcp-client', req: { kind: 'dhcp.restart', iface: PC } }]);
    expect(w.dev('pc1').port(PC)!.l3.ipv4).toBeUndefined();
    w.runFor(5 * SEC);
    expect(w.dev('pc1').port(PC)!.l3.ipv4?.address).toMatch(/^10\.20\.0\./);
    const discovers = w.sentBy('pc1').filter((p) => p.meta.tag === 'dhcp-discover');
    expect(discovers).toHaveLength(2);
    expect(discovers[1]!.layer('dhcp')!.fields.xid).not.toBe(first.layer('dhcp')!.fields.xid);
    expect(w.sentBy('pc1').some((p) => p.meta.tag === 'dhcp-release')).toBe(false);
  });

  it('ignores interfaces without DHCP and waits for link-up on a shut interface', () => {
    const w = world();
    const count = w.sentBy('pc1').length;
    w.act('pc1', 'cdp', [{ type: 'request', to: 'dhcp-client', req: { kind: 'dhcp.restart', iface: 'missing' } }]);
    expect(w.sentBy('pc1')).toHaveLength(count);
    w.iface('pc1', PC, 'shutdown');
    const afterShutdown = w.sentBy('pc1').length;
    w.act('pc1', 'cdp', [{ type: 'request', to: 'dhcp-client', req: { kind: 'dhcp.restart', iface: PC } }]);
    w.runFor(SEC);
    expect(w.sentBy('pc1')).toHaveLength(afterShutdown);
    expect(w.dev('pc1').port(PC)!.l3.ipv4).toBeUndefined();
    w.iface('pc1', PC, 'no shutdown');
    w.runFor(5 * SEC);
    expect(w.dev('pc1').port(PC)!.l3.ipv4?.address).toMatch(/^192\.168\.1\./);
  });
});
