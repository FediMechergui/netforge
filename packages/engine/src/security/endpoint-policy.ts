import {inSubnet,parseCidr,parseIpv4} from '../contracts/addr.js';
import {inSubnet6,parseCidr6,parseIpv6} from '../core/addr6.js';
import type {EndpointFile,EndpointPolicy,EndpointRight,EndpointUser} from '../contracts/security.js';
import {HOUR,type SimTime} from '../contracts/time.js';

export function endpointPrefix(path:string,prefix:string):boolean{return path===prefix||path.startsWith(prefix.endsWith('/')?prefix:prefix+'/');}
export function validEndpointRemote(value:string):boolean{return value==='any'||parseIpv4(value)!==null||parseIpv6(value)!==null||parseCidr(value)!==null||parseCidr6(value)!==null;}
export function endpointRemoteMatches(rule:string,address:string):boolean {
  if(parseIpv4(address)===null&&parseIpv6(address)===null)return false;
  if(rule==='any')return true;
  const v4=parseCidr(rule);if(v4)return parseIpv4(address)!==null&&inSubnet(address,v4.network,v4.prefixLen);
  const v6=parseCidr6(rule);if(v6)return parseIpv6(address)!==null&&inSubnet6(address,v6.network,v6.prefixLen);
  if(parseIpv4(rule)!==null)return parseIpv4(rule)===parseIpv4(address);
  return parseIpv6(rule)!==null&&parseIpv6(address)!==null&&inSubnet6(address,rule,128);
}
/** Every selected access model must permit the operation. Administrator privilege never bypasses MAC/RBAC/ABAC. */
export function endpointPermission(policy:EndpointPolicy,user:EndpointUser,file:EndpointFile,right:EndpointRight,at:SimTime):string|null {
  if(user.disabled)return 'The user is disabled.';
  if(file.quarantined)return 'The file is quarantined; its original contents are retained.';
  for(const model of policy.accessModels){
    if(model==='dac'){
      const aces=file.acl.filter(a=>a.principal==='everyone'||a.principal==='user:'+user.id||user.groups.some(g=>a.principal==='group:'+g));
      if(aces.some(a=>a.deny.includes(right)))return 'An explicit discretionary ACL denies this operation.';
      const shift=file.owner===user.id?6:user.groups.includes(file.group)?3:0,bit=right==='read'?4:right==='write'?2:1;
      if(!user.administrator&&!aces.some(a=>a.allow.includes(right))&&!((file.mode>>shift)&bit))return 'The owner/group/other permissions deny this operation.';
      if(right==='execute'&&file.kind==='file'&&!(file.mode&0o111)&&!aces.some(a=>a.allow.includes(right)))return 'The file is not executable.';
    }else if(model==='mac'){
      if(right==='write'?user.clearance>file.classification:user.clearance<file.classification)return 'The mandatory classification policy denies this operation.';
    }else if(model==='rbac'){
      if(!policy.roleRules.some(r=>user.roles.includes(r.role)&&endpointPrefix(file.path,r.prefix)&&r.rights.includes(right)))return 'No assigned role permits this operation.';
    }else{
      const hour=Math.floor(at/HOUR)%24;
      if(!policy.attributeRules.some(r=>endpointPrefix(file.path,r.prefix)&&r.rights.includes(right)&&Object.entries(r.attributes).every(([k,v])=>user.attributes[k]===v)&&(!r.hours||r.hours[0]===r.hours[1]||(r.hours[0]<r.hours[1]?hour>=r.hours[0]&&hour<r.hours[1]:hour>=r.hours[0]||hour<r.hours[1]))))return 'The attribute or simulated-time policy denies this operation.';
    }
  }
  return null;
}
