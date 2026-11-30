import {describe,expect,it} from 'vitest';
import {SEC} from '../src/contracts/time.js';
import {createStagedSimulation} from './staged.world.js';
import {readPrivateVlans} from '../src/protocols/l2/private-vlan.js';
import {parseConfigText} from '../src/cli/config-ast.js';
function fixture(){const sim=createStagedSimulation({stage:'P3c',seed:13});sim.addDevice({id:'s',type:'switch.nfc2960',name:'SW'});sim.runFor(60*SEC);const session=sim.cli.open('s','console');
  const cmd=(line:string)=>sim.cli.exec(session,line),ok=(line:string)=>{const r=cmd(line);expect(r.error,line).toBeUndefined();return r.output;};ok('enable');ok('configure terminal');
  for(const line of ['vlan 101','private-vlan isolated','exit','vlan 102-104','private-vlan community','exit','vlan 100','private-vlan primary','private-vlan association 101-104','exit'])ok(line);
  return {sim,cmd,ok};}
describe('Private VLAN console configuration and persistence',()=>{
  it('adds and removes associations without replacing the role and refuses multiple primaries or isolated members',()=>{
    const {cmd,ok}=fixture();ok('vlan 100');ok('no private-vlan association 104');ok('private-vlan association add 104');ok('exit');ok('vlan 200');ok('private-vlan primary');expect(cmd('private-vlan association 101').error?.message).toContain('only one primary');ok('exit');ok('vlan 104');expect(cmd('private-vlan isolated').error?.message).toContain('only one isolated');
    ok('end');const plan=readPrivateVlans(parseConfigText(ok('show running-config')));expect(plan.roles.get(100)).toBe('primary');expect(plan.associations.get(100)).toEqual([101,102,103,104]);
  });
  it('authors inactive mappings before port mode, then adjusts and removes them through the console',()=>{
    const {ok}=fixture();ok('interface FastEthernet0/1');ok('switchport private-vlan mapping 100 101');ok('switchport private-vlan mapping 100 add 102');ok('switchport mode private-vlan promiscuous');ok('switchport private-vlan mapping 100 remove 101');ok('end');expect(ok('show interfaces private-vlan mapping')).toContain('secondary 102');
    ok('configure terminal');ok('interface FastEthernet0/1');ok('no switchport private-vlan mapping 200');ok('end');expect(ok('show interfaces private-vlan mapping')).toContain('secondary 102');
    ok('configure terminal');ok('interface FastEthernet0/1');ok('no switchport private-vlan mapping 100');ok('end');expect(ok('show interfaces private-vlan mapping')).toContain('inactive: no mapping');
  });
  it('supports multiple private trunk domains and canonical native/allowed VLAN edits',()=>{
    const {ok,cmd}=fixture();for(const line of ['vlan 201','private-vlan isolated','exit','vlan 200','private-vlan primary','private-vlan association 201','exit','interface GigabitEthernet0/1','switchport mode private-vlan trunk secondary','switchport private-vlan association trunk 100 101','switchport private-vlan association trunk 200 201','switchport private-vlan trunk native vlan 200','switchport private-vlan trunk allowed vlan 100,200','switchport private-vlan trunk allowed vlan add 30','switchport private-vlan trunk allowed vlan remove 30'])ok(line);
    expect(cmd('switchport private-vlan association trunk 100 102').error?.message).toContain('isolated secondary');ok('end');const output=ok('show interfaces GigabitEthernet0/1 switchport');expect(output).toContain('private-vlan isolated-trunk');expect(output).toContain('primary 200, secondary 201');expect(output).toContain('100,200');
  });
  it('keeps private trunk bundle members consistent and refuses private access bundles',()=>{
    const {ok,cmd}=fixture();ok('interface FastEthernet0/1');ok('switchport mode private-vlan host');ok('switchport private-vlan host-association 100 101');expect(cmd('channel-group 1 mode on').error?.message).toContain('cannot join');ok('switchport mode trunk');ok('channel-group 1 mode on');ok('exit');ok('interface Port-channel1');ok('switchport mode private-vlan trunk promiscuous');ok('switchport private-vlan mapping trunk 100 101-104');ok('end');expect(ok('show interfaces FastEthernet0/1 switchport')).toContain('private-vlan promiscuous-trunk');
    ok('configure terminal');ok('interface FastEthernet0/1');expect(cmd('switchport private-vlan mapping trunk 100 101').error?.message).toContain('logical Port-channel');
  });
});
