import {describe,expect,it} from 'vitest';
import {parseConfigText} from '../src/cli/config-ast.js';
import {readPrivateVlans,privateIngress,privateEgress,privateSviFlow} from '../src/protocols/l2/private-vlan.js';
import {readSwitchport} from '../src/protocols/l2/switchport-config.js';
import {carries,classify} from '../src/protocols/l2/membership.js';
const domain=`vlan 100\n private-vlan primary\n private-vlan association 101-103\nvlan 101\n private-vlan isolated\nvlan 102\n private-vlan community\nvlan 103\n private-vlan community\n`;
const fixture=(mode:string,map:string,extra='')=>{const ast=parseConfigText(`${domain}interface Fa0/1\n switchport mode ${mode}\n ${map}\n${extra}`);return {ast,plan:readPrivateVlans(ast),cfg:readSwitchport(ast,'Fa0/1')};};
describe('Private VLAN direction, tag and invalid configuration rules',()=>{
  it('keeps role and associations separately through canonical save/reparse',()=>{
    const {ast,plan}=fixture('private-vlan host','switchport private-vlan host-association 100 101');
    expect(plan.roles.get(100)).toBe('primary');expect(plan.associations.get(100)).toEqual([101,102,103]);
    expect(readPrivateVlans(parseConfigText(ast.render()))).toEqual(plan);
    ast.set([['vlan','100']],['private-vlan','primary']);expect(readPrivateVlans(ast).associations.get(100)).toEqual([101,102,103]);
  });
  it('isolates host ports even within one isolated secondary but permits community peers',()=>{
    for(const origin of [101,102,103])for(const target of [101,102,103]){
      const f=fixture('private-vlan host',`switchport private-vlan host-association 100 ${origin}`),g=fixture('private-vlan host',`switchport private-vlan host-association 100 ${target}`);
      const source=privateIngress(f.plan,f.cfg,'access',100);expect('error' in source).toBe(false);if('error' in source)throw Error(source.error);
      expect(privateEgress(g.plan,g.cfg,'access',source.flow!)).toBe(origin!==101&&origin===target?100:undefined);
    }
  });
  it('maps gateway traffic and restricts a locally selected secondary set in both directions',()=>{
    const host=fixture('private-vlan host','switchport private-vlan host-association 100 101'),prom=fixture('private-vlan promiscuous','switchport private-vlan mapping 100 101');
    expect(privateEgress(prom.plan,prom.cfg,'access',{primary:100,secondary:101,kind:'isolated'})).toBe(100);
    expect(privateEgress(prom.plan,prom.cfg,'access',{primary:100,secondary:102,kind:'community'})).toBeUndefined();
    const source=privateIngress(prom.plan,prom.cfg,'access',100);if('error' in source)throw Error(source.error);
    expect(privateEgress(host.plan,host.cfg,'access',source.flow!)).toBe(100);
    const other=fixture('private-vlan host','switchport private-vlan host-association 100 102');expect(privateEgress(other.plan,other.cfg,'access',source.flow!)).toBeUndefined();
  });
  it('carries source secondary tags upstream and primary tags downstream on standard trunks',()=>{
    const f=fixture('trunk','switchport trunk allowed vlan 100-103');
    expect(privateIngress(f.plan,f.cfg,'trunk',101)).toMatchObject({vlan:100,flow:{kind:'isolated',secondary:101}});
    expect(privateEgress(f.plan,f.cfg,'trunk',{primary:100,secondary:102,kind:'community'})).toBe(102);
    expect(privateEgress(f.plan,f.cfg,'trunk',{primary:100,kind:'promiscuous'})).toBe(100);
  });
  it('translates isolated and promiscuous trunks at their non-private neighbors',()=>{
    const iso=fixture('private-vlan trunk secondary','switchport private-vlan association trunk 100 101\n switchport private-vlan trunk allowed vlan 100');
    expect(classify({port:'Fa0/1',config:iso.cfg,oper:'trunk'},101,()=>true)).toEqual({ok:true,vlan:101});
    expect(privateIngress(iso.plan,iso.cfg,'trunk',100)).toHaveProperty('error');
    expect(privateEgress(iso.plan,iso.cfg,'trunk',{primary:100,kind:'promiscuous'})).toBe(101);
    expect(privateEgress(iso.plan,iso.cfg,'trunk',{primary:100,secondary:101,kind:'isolated'})).toBeUndefined();
    const prom=fixture('private-vlan trunk promiscuous','switchport private-vlan mapping trunk 100 101-103');
    expect(privateEgress(prom.plan,prom.cfg,'trunk',{primary:100,secondary:102,kind:'community'})).toBe(100);
    expect(privateIngress(prom.plan,prom.cfg,'trunk',102)).toHaveProperty('error');
    expect(privateIngress(prom.plan,prom.cfg,'trunk',20)).toEqual({vlan:20});
  });
  it('never treats an ordinary access port or incomplete private mode as a shared gateway',()=>{
    const normal=fixture('access','switchport access vlan 100');expect(privateIngress(normal.plan,normal.cfg,'access',100)).toHaveProperty('error');
    const bad=fixture('private-vlan host','');expect(bad.cfg.accessVlan).toBe(0);expect(carries({port:'Fa0/1',config:bad.cfg,oper:'access',privateVlans:bad.plan},100,()=>true)).toBeUndefined();
    const unknown=fixture('private-vlan wrong','');expect(unknown.cfg.privateVlan?.mode).toBe('invalid');
  });
  it('refuses orphan, multiple-parent and multiple-isolated imported domains',()=>{
    for(const tail of ['vlan 200\n private-vlan primary\n private-vlan association 101','vlan 103\n private-vlan isolated','vlan 100\n private-vlan association 999']){
      const f=fixture('private-vlan host','switchport private-vlan host-association 100 101',tail);expect(privateIngress(f.plan,f.cfg,'access',100)).toHaveProperty('error');
    }
  });
  it('only permits routed primary SVIs with active secondary mappings',()=>{
    const {plan}=fixture('access','',`interface Vlan100\n private-vlan mapping 101,102`);
    expect(privateSviFlow(plan,100)).toMatchObject({vlan:100,flow:{mapped:[101,102]}});expect(privateSviFlow(plan,101)).toHaveProperty('error');
    expect(privateSviFlow(readPrivateVlans(parseConfigText(domain)),100)).toHaveProperty('error');
  });
});
