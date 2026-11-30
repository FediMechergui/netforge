import type {EndpointFirewallRule,EndpointPolicy} from '../contracts/security.js';

/** Small, explicit simulator controls; the endpoint validates the complete result before adopting it. */
export function endpointPolicyChange(policy:EndpointPolicy,args:readonly string[],path:(value:string)=>string):EndpointPolicy{
  const next=structuredClone(policy),[section,operation,...values]=args;
  const toggle=()=>{if(values.length||!['on','off'].includes(operation??''))throw new Error('Use on or off.');return operation==='on';};
  if(section==='access'){
    const models=args.slice(1);if(!models.length||models.some(model=>!['dac','mac','rbac','abac'].includes(model))||new Set(models).size!==models.length)throw new Error('Choose one or more distinct access models: dac mac rbac abac.');
    next.accessModels=models as EndpointPolicy['accessModels'];
  }else if(section==='protection')next.protection.enabled=toggle();
  else if(section==='quarantine-on-execute')next.protection.quarantineOnExecute=toggle();
  else if(section==='allowlist'){
    if(operation==='on'||operation==='off')next.applicationAllowlist.enabled=toggle();
    else{
      if(values.length!==1||!['add','remove'].includes(operation??''))throw new Error('Use policy allowlist on|off or policy allowlist add|remove PATH.');
      const executable=path(values[0]!);next.applicationAllowlist.paths=operation==='add'?[...new Set([...next.applicationAllowlist.paths,executable])]:next.applicationAllowlist.paths.filter(value=>value!==executable);
    }
  }else if(section==='firewall'){
    if(operation==='on'||operation==='off')next.firewall.enabled=toggle();
    else if(operation==='default-in'||operation==='default-out'){
      if(values.length!==1||!['allow','deny'].includes(values[0]!))throw new Error('Choose allow or deny for the default direction.');
      next.firewall[operation==='default-in'?'defaultIn':'defaultOut']=values[0] as 'allow'|'deny';
    }else if(operation==='remove'){
      if(values.length!==1||!next.firewall.rules.some(rule=>rule.id===values[0]))throw new Error('Choose a known firewall rule ID.');
      next.firewall.rules=next.firewall.rules.filter(rule=>rule.id!==values[0]);
    }else if(operation==='add'){
      const [id,direction,protocol,action,remote,...ports]=values;
      if(!id||!direction||!protocol||!action||!remote||!['in','out'].includes(direction)||!['tcp','udp','icmp','any'].includes(protocol)||!['allow','deny'].includes(action)||ports.length%2||ports.length>4)throw new Error('Use policy firewall add ID in|out tcp|udp|icmp|any allow|deny ADDRESS [local-port N] [remote-port N].');
      if(next.firewall.rules.some(rule=>rule.id===id))throw new Error('This firewall rule ID already exists. Remove it before replacing it.');
      const rule:EndpointFirewallRule={id,direction:direction as 'in'|'out',protocol:protocol as EndpointFirewallRule['protocol'],action:action as 'allow'|'deny',remote};
      for(let i=0;i<ports.length;i+=2){const field=ports[i]==='local-port'?'localPort':ports[i]==='remote-port'?'remotePort':undefined,value=ports[i+1]!;if(!field||rule[field]!==undefined||!/^\d{1,5}$/.test(value)||Number(value)<1||Number(value)>65535)throw new Error('Use each port selector once, with a port from 1 through 65535.');rule[field]=Number(value);}
      next.firewall.rules=[...next.firewall.rules,rule];
    }else throw new Error('Use policy firewall on|off, default-in|default-out allow|deny, add or remove.');
  }else throw new Error('Use policy show, load FILE, access, allowlist, firewall, protection or quarantine-on-execute.');
  return next;
}
