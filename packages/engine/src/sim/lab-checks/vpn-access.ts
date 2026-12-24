import type {LabAssertion} from '../../contracts/scenario.js';
import type {Simulation} from '../../contracts/simulation.js';
import type {PortalCommand} from '../../contracts/process.js';
import {SEC} from '../../contracts/time.js';
import {canonicalJson,deviceNamed,fail,noDevice,pingAddressOf,type Check,type CloneHost} from './core.js';

type Trial = Extract<LabAssertion,{kind:'vpnAccess'}>;
type Result = {token:string;ok:boolean;message:string;route?:string;status?:number;text?:string};
type State = {state:string;reason?:string;history:Result[]};
type Audit = {history:{event:string;resource?:string}[]};

/** Exercise new sockets in an isolated world. Inspect the actual origin of each request and require a real reply. */
export function checkVpnAccess(sim:Simulation,host:CloneHost,a:Trial):Check {
  for (const name of [a.from,a.gateway,a.server,a.privateServer]) {
    if (name && !deviceNamed(sim,name)) return noDevice(name);
  }
  return host.run([],0,canonicalJson(a),entry=>{
    if (!entry.clone) return fail(entry.error ?? 'Cannot start the portal check.');
    const world = entry.clone;
    const pc = deviceNamed(world,a.from)!, portal = deviceNamed(world,a.gateway)!, server = deviceNamed(world,a.server)!;
    const gateway = pingAddressOf(portal,4), dst = pingAddressOf(server,4), src = pingAddressOf(pc,4);
    if (!gateway || !dst || !src || !pc.processes.has('http-client') || !portal.processes.has('http-server')) {
      return fail('Use an IPv4 workstation, portal and web server.');
    }
    const view = () => pc.processes.get('http-client')!.stateSnapshot().state.vpn as State | undefined;
    const log = () => (portal.processes.get('http-server')!.stateSnapshot().state.portal as Audit | undefined)?.history ?? [];
    function request(cmd:PortalCommand) {
      const {requestId} = world.hostRequest(pc.id,{app:'vpn.command',...cmd});
      if (world.runFor(4*SEC,{maxEvents:40000}).stopped === 'maxEvents') return;
      return view()?.history.find(r=>r.token===requestId);
    }
    const start = world.trace(0).next;
    const sent = (device:string,address:string) => world.trace(start).events.some(e =>
      e.kind === 'frameTx' && e.from.device === device && world.pdu(e.pdu.id)?.layer('ipv4')?.fields.dst === address);
    const protectedFrame = () => world.trace(start).events.some(e=>{
      if (e.kind !== 'frameTx' || e.from.device !== pc.id) return false;
      const pdu = world.pdu(e.pdu.id);
      return pdu?.meta.protectedBy === 'tls' && pdu.layer('ipv4')?.fields.dst === gateway;
    });
    const content = (r:Result|undefined) => !!r?.ok && r.status === 200 && !!r.text?.includes(a.responseContains ?? '');
    const get = () => request({op:'get',host:dst,path:a.path});
    if (a.expect === 'direct') {
      const privateHost = a.privateServer && pingAddressOf(deviceNamed(world,a.privateServer)!,4);
      if (!privateHost) return fail('Restore the private web server.');
      const direct = get();
      if (!content(direct) || direct?.route !== 'direct' || !sent(pc.id,dst) || sent(pc.id,gateway)) {
        return fail('Read the public page directly while signed out.');
      }
      const blocked = request({op:'get',host:privateHost,path:a.path});
      if (!blocked || blocked.ok || blocked.route !== 'tunnel' || sent(pc.id,privateHost)) return fail('Keep the private destination on the VPN even when signed out.');
      return {pass:true,detail:'Public HTTP 200 from the workstation. The private route stayed closed.'};
    }
    const signedIn = request({op:'connect',gateway,user:a.user,code:a.code});
    if (!signedIn?.ok || view()?.state !== 'connected' || !protectedFrame()) return fail('Sign in over simulated TLS with the assigned account.');
    if (a.expect === 'revoked') {
      // Revoke a working session in this copy only, then verify the formerly authorized identity cannot return.
      const r = world.configure(portal.id,['vpn user '+a.user+' '+a.code+' revoked']);
      if (!r.ok || world.runFor(2*SEC,{maxEvents:30000}).stopped === 'maxEvents' || view()?.state !== 'offline' || view()?.reason !== 'Account revoked') {
        return fail('A live revocation must close the original session.');
      }
      if (!a.former || a.former.user === a.user) return fail('A separate training account is required.');
      const former = request({op:'connect',gateway,user:a.former.user,code:a.former.code});
      if (former?.message !== 'Account revoked' || view()?.state !== 'offline') return fail('Verify the departed user is revoked with the original training code.');
      return {pass:true,detail:'Active access was withdrawn and the departed account was refused.'};
    }
    const result = get();
    if (result?.route !== 'tunnel' || sent(pc.id,dst)) return fail('Send the page request through the portal without contacting the origin directly.');
    const resource = dst+a.path;
    if (a.expect === 'denied') {
      if (result.status !== 403 || sent(portal.id,dst) || !log().some(x=>x.event==='Denied' && x.resource===resource)) {
        return fail('Refuse the signed-in request at the portal before the private server receives it.');
      }
      return {pass:true,detail:'Authenticated request denied at the portal with HTTP 403.'};
    }
    if (!content(result) || !sent(portal.id,dst) || !log().some(x=>x.event==='Forwarded' && x.resource===resource)) {
      return fail('Relay the exact private page through the portal and receive the expected text.');
    }
    return {pass:true,detail:'The approved page returned HTTP 200 through the portal.'};
  },{isolated:true});
}
