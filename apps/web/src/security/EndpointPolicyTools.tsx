import {useState} from 'react';
import type {EndpointPolicy} from '@netforge/engine/contracts';
import {endpointArgument} from './model';

export function EndpointPolicyTools({policy,disabled,run}:{policy:EndpointPolicy;disabled:boolean;run:(command:string)=>Promise<void>}){
  const [path,setPath]=useState(''),[policyFile,setPolicyFile]=useState('');
  const [id,setId]=useState(''),[direction,setDirection]=useState('in'),[protocol,setProtocol]=useState('tcp'),[action,setAction]=useState('allow'),[remote,setRemote]=useState('any'),[localPort,setLocalPort]=useState(''),[remotePort,setRemotePort]=useState('');
  const change=(section:string,on:boolean)=>void run(`policy ${section} ${on?'on':'off'}`);
  return <fieldset className="security-policy-tools" disabled={disabled}><legend>Endpoint policy controls</legend>
    <p className="desk-note">Changes use the selected account and appear in the activity log. Rules apply in displayed order; the first match wins.</p>
    <label><input type="checkbox" checked={policy.protection.enabled} onChange={event=>change('protection',event.target.checked)}/> Enable endpoint protection</label>
    <label><input type="checkbox" checked={policy.protection.quarantineOnExecute} onChange={event=>change('quarantine-on-execute',event.target.checked)}/> Quarantine authored indicators when executed</label>
    <label><input type="checkbox" checked={policy.applicationAllowlist.enabled} onChange={event=>change('allowlist',event.target.checked)}/> Enable application allowlist</label>
    <ul className="security-policy-paths">{policy.applicationAllowlist.paths.map(value=><li key={value}><code>{value}</code><button type="button" className="btn btn-small" aria-label={`Remove allowed executable ${value}`} onClick={()=>void run(`policy allowlist remove ${endpointArgument(value)}`)}>Remove</button></li>)}</ul>
    <form className="security-policy-form" onSubmit={event=>{event.preventDefault();if(path.trim())void run(`policy allowlist add ${endpointArgument(path)}`);}}><label>Allowed executable path<input aria-label="Allowed executable path" value={path} maxLength={512} onChange={event=>setPath(event.target.value)}/></label><button className="btn" disabled={!path.trim()}>Add executable</button></form>
    <label><input type="checkbox" checked={policy.firewall.enabled} onChange={event=>change('firewall',event.target.checked)}/> Enable host firewall</label>
    <div className="security-policy-form">{(['in','out'] as const).map(value=><label key={value}>Default {value==='in'?'inbound':'outbound'} action<select aria-label={`Default ${value==='in'?'inbound':'outbound'} action`} value={policy.firewall[value==='in'?'defaultIn':'defaultOut']} onChange={event=>void run(`policy firewall default-${value} ${event.target.value}`)}><option value="deny">Deny</option><option value="allow">Allow</option></select></label>)}</div>
    <div className="security-table"><table className="desk-table"><caption>Host firewall rules in evaluation order</caption><thead><tr><th>Rule</th><th>Match</th><th>Action</th><th>Controls</th></tr></thead><tbody>{policy.firewall.rules.map(rule=><tr key={rule.id}><td>{rule.id}</td><td>{rule.direction} · {rule.protocol} · {rule.remote}<small>Local port {rule.localPort??'any'} · remote port {rule.remotePort??'any'}</small></td><td>{rule.action}</td><td><button type="button" className="btn btn-small" aria-label={`Remove firewall rule ${rule.id}`} onClick={()=>void run(`policy firewall remove ${endpointArgument(rule.id)}`)}>Remove</button></td></tr>)}</tbody></table></div>
    <form className="security-policy-form" onSubmit={event=>{event.preventDefault();void run(`policy firewall add ${endpointArgument(id)} ${direction} ${protocol} ${action} ${endpointArgument(remote)}${localPort?` local-port ${localPort}`:''}${remotePort?` remote-port ${remotePort}`:''}`);}}>
      <label>Rule ID<input aria-label="Host firewall rule ID" value={id} required maxLength={100} pattern="[a-zA-Z0-9][a-zA-Z0-9._:-]*" onChange={event=>setId(event.target.value)}/></label>
      <label>Direction<select aria-label="Host firewall direction" value={direction} onChange={event=>setDirection(event.target.value)}><option value="in">Inbound</option><option value="out">Outbound</option></select></label>
      <label>Protocol<select aria-label="Host firewall protocol" value={protocol} onChange={event=>{setProtocol(event.target.value);if(event.target.value==='icmp'){setLocalPort('');setRemotePort('');}}}>{['tcp','udp','icmp','any'].map(value=><option key={value} value={value}>{value.toUpperCase()}</option>)}</select></label>
      <label>Action<select aria-label="Host firewall action" value={action} onChange={event=>setAction(event.target.value)}><option value="allow">Allow</option><option value="deny">Deny</option></select></label>
      <label>Remote address / prefix<input aria-label="Host firewall remote address" value={remote} required maxLength={64} onChange={event=>setRemote(event.target.value)}/></label>
      <label>Local port<input aria-label="Host firewall local port" type="number" min={1} max={65535} disabled={protocol==='icmp'} value={localPort} onChange={event=>setLocalPort(event.target.value)}/></label>
      <label>Remote port<input aria-label="Host firewall remote port" type="number" min={1} max={65535} disabled={protocol==='icmp'} value={remotePort} onChange={event=>setRemotePort(event.target.value)}/></label>
      <button className="btn">Add firewall rule</button>
    </form>
    <details><summary>Access models and complete policy files</summary><p>Every selected model must allow an operation. A policy file can define role rules, attribute conditions, time windows and ordered firewall rules.</p>
      <div className="security-policy-models">{(['dac','mac','rbac','abac'] as const).map(model=><label key={model}><input type="checkbox" checked={policy.accessModels.includes(model)} disabled={policy.accessModels.length===1&&policy.accessModels.includes(model)} onChange={event=>void run('policy access '+(event.target.checked?[...policy.accessModels,model]:policy.accessModels.filter(value=>value!==model)).join(' '))}/>{model.toUpperCase()}</label>)}</div>
      <form className="security-policy-form" onSubmit={event=>{event.preventDefault();if(policyFile.trim())void run(`policy load ${endpointArgument(policyFile)}`);}}><label>Simulated JSON policy file<input aria-label="Simulated JSON policy file" value={policyFile} maxLength={512} onChange={event=>setPolicyFile(event.target.value)}/></label><button className="btn" disabled={!policyFile.trim()}>Load policy file</button></form>
      <button type="button" className="btn" onClick={()=>void run('policy show')}>Print complete policy to terminal</button>
    </details>
  </fieldset>;
}
