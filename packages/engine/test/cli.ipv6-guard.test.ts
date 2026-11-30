import {describe,expect,it} from 'vitest';
import {SEC} from '../src/contracts/time.js';
import {readIpv6Guards} from '../src/protocols/l2/ipv6-guard.js';
import {parseConfigText} from '../src/cli/config-ast.js';
import {createStagedSimulation} from './staged.world.js';

describe('IPv6 guard CLI policies and attachments',()=>{
  const setup=()=>{
    const sim=createStagedSimulation({stage:'P3c',seed:6});sim.addDevice({id:'sw',name:'SW',type:'switch.nfc2960'});sim.runFor(60*SEC);
    const session=sim.cli.open('sw','console'),cmd=(line:string)=>{const result=sim.cli.exec(session,line);expect(result.error,line).toBeUndefined();return result;};
    cmd('enable');cmd('configure terminal');return {sim,session,cmd,read:()=>readIpv6Guards(sim.device('sw')!.running)};
  };
  it('enters and exits both policy modes, changes role/trust, persists and displays attachments',()=>{
    const {sim,cmd,read}=setup();
    expect(cmd('ipv6 nd raguard policy EDGE').prompt).toBe('SW(config-ra-guard)#');
    cmd('device-role router');cmd('trusted-port');cmd('no trusted-port');cmd('unknown-next-header permit');cmd('no unknown-next-header');cmd('exit');
    expect(cmd('ipv6 dhcp guard policy SERVER').prompt).toBe('SW(config-dhcp-guard)#');cmd('device-role server');cmd('exit');
    cmd('interface fa0/1');cmd('ipv6 nd raguard attach-policy EDGE');cmd('ipv6 dhcp guard attach-policy SERVER');cmd('end');
    expect(read().policies.get('ra:EDGE')).toMatchObject({role:'router',trusted:false,allowUnknown:false});
    expect(cmd('show ipv6 nd raguard').output).toContain('FastEthernet0/1: EDGE; inspected 0, dropped 0');
    expect(cmd('show ipv6 dhcp guard | include SERVER').output).toContain('role server');
    expect(readIpv6Guards(parseConfigText(sim.device('sw')!.running.render()))).toEqual(read());
  });
  it('refuses missing policies, ignores a mismatched named removal, and replaces/removes default guards',()=>{
    const {sim,session,cmd,read}=setup();
    cmd('ipv6 nd raguard policy EDGE');cmd('exit');cmd('interface fa0/1');
    expect(sim.cli.exec(session,'ipv6 nd raguard attach-policy MISSING').error?.message).toContain('does not exist');
    cmd('ipv6 nd raguard attach-policy EDGE');cmd('no ipv6 nd raguard attach-policy MISSING');
    expect(read().ports.get('FastEthernet0/1')?.[0]?.policy).toBe('EDGE');
    cmd('ipv6 nd raguard');expect(read().ports.get('FastEthernet0/1')?.[0]?.policy).toBeUndefined();
    cmd('no ipv6 nd raguard');expect(read().ports.size).toBe(0);
  });
  it('uses restrictive defaults after deleting an attached policy and validates names atomically',()=>{
    const {sim,session,cmd,read}=setup();
    expect(sim.cli.exec(session,`ipv6 nd raguard policy ${'x'.repeat(65)}`).error?.message).toContain('1–64');
    cmd('ipv6 dhcp guard policy SERVER');cmd('device-role server');cmd('exit');cmd('interface fa0/1');cmd('ipv6 dhcp guard attach-policy SERVER');cmd('exit');cmd('no ipv6 dhcp guard policy SERVER');cmd('end');
    expect(read().policies.size).toBe(0);expect(cmd('show ipv6 dhcp guard').output).toContain('missing; default restrictions');
  });
  it('requires first-hop policies on a Port-channel and refuses conflicting member configuration atomically',()=>{
    const {sim,session,cmd}=setup();
    cmd('interface fa0/1');cmd('ipv6 nd raguard');
    expect(sim.cli.exec(session,'channel-group 1 mode on').error?.message).toContain('Move IPv6');
    cmd('no ipv6 nd raguard');cmd('ipv6 nd inspection');
    expect(sim.cli.exec(session,'channel-group 1 mode on').error?.message).toContain('Move IPv6');
    cmd('no ipv6 nd inspection');cmd('channel-group 1 mode on');
    for(const line of ['ipv6 nd raguard','ipv6 dhcp guard','ipv6 nd inspection'])expect(sim.cli.exec(session,line).error?.message,line).toContain('Port-channel');
    cmd('exit');cmd('interface Port-channel1');cmd('ipv6 nd raguard');cmd('ipv6 dhcp guard');cmd('ipv6 nd inspection');cmd('end');
    expect(cmd('show ipv6 nd raguard').output).toContain('Port-channel1: default');
  });
});
