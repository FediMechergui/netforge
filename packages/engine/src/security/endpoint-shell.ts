import type {EndpointResult} from '../contracts/security.js';
import {formatSimTime} from '../contracts/time.js';
import {ENDPOINT_LIMITS,endpointPath} from './endpoint-schema.js';
import {SecurityEndpoint} from './endpoint.js';
import {endpointPolicyChange} from './endpoint-policy-command.js';
import { logSearchHelp as searchHelp } from './log-search.js';
import { deskHelp } from './incident-desk.js';
const logSearchHelp = searchHelp + '\n' + deskHelp;

/** Tokenizes a bounded teaching shell; no pipelines, expansion, host execution or command substitution. */
export function endpointWords(line:string):string[]{
  if(line.length>ENDPOINT_LIMITS.commandChars||/[\u0000-\u001f]/.test(line))throw new Error('Command exceeds the endpoint shell limits.');
  const words:string[]=[];let word='',quote='',started=false;
  for(let i=0;i<line.length;i++){
    const c=line[i]!;
    if(quote){if(c===quote)quote='';else if(c==='\\'&&line[i+1]===quote){word+=quote;i++;}else word+=c;started=true;}
    else if(c==='"'||c==="'"){quote=c;started=true;}
    else if(/[;&|`$]/.test(c))throw new Error('Pipelines, chaining and expansion are outside this simulated shell.');
    else if(/\s/.test(c)){if(started){words.push(word);word='';started=false;}}
    else{word+=c;started=true;}
  }
  if(quote)throw new Error('Unclosed quote.');if(started)words.push(word);if(words.length>64)throw new Error('Too many command arguments.');return words;
}
export class EndpointShell {
  private cwd:string;
  private readonly os:'linux'|'windows';
  private refused=false;
  private initialCwd:string|undefined;
  constructor(private readonly endpoint:SecurityEndpoint,private readonly userId:string,cwd?:string){this.os=endpoint.snapshot().fixture.os;this.cwd=this.os==='windows'?'C:/':'/';this.initialCwd=cwd;}
  workingDirectory():string{return this.cwd;}
  prompt():string{return this.os==='windows'?`${this.cwd.replace(/\//g,'\\')}> `:`${this.userId}@${this.endpoint.snapshot().fixture.hostname}:${this.cwd}$ `;}
  private path(value:string):string{return endpointPath(value,this.os,this.cwd);}
  private result<T>(result:EndpointResult<T>,render:(value:T)=>string=()=> ''):string{if(!result.ok){this.refused=true;return `Access refused: ${result.reason}`;}return render(result.value);}
  execute(line:string):{output:string;ok:boolean}{
    try{
      this.refused=false;
      const view=this.endpoint.snapshot(),user=view.fixture.users.find(u=>u.id===this.userId&&!u.disabled);
      if(!view.powered||!user)return {output:'The endpoint or this user is unavailable.',ok:false};
      if(this.initialCwd!==undefined){const path=this.path(this.initialCwd),allowed=this.endpoint.list(this.userId,path);if(!allowed.ok)return {ok:false,output:'Access refused: '+allowed.reason};this.cwd=path;this.initialCwd=undefined;}
      const [raw,...args]=endpointWords(line);if(!raw)return {output:'',ok:true};const cmd=raw.toLowerCase();
      const count=(min:number,max=min)=>{if(args.length<min||args.length>max)throw new Error('Incorrect arguments; use help for this command.');};
      let output:string;
      if(cmd==='help'){count(0);output=(this.os==='linux'?'whoami, id, hostname, pwd, cd PATH, ls [PATH], cat FILE, echo TEXT > FILE, mkdir PATH, chmod MODE FILE, chown USER[:GROUP] FILE, rm FILE, ps, kill PID, run FILE [ARGS], spawn PARENT_PID FILE [ARGS], systemctl start|stop|restart SERVICE, netstat, journalctl':'whoami, hostname, Get-Location, Set-Location PATH, dir [PATH], type FILE, echo TEXT > FILE, mkdir PATH, icacls FILE /grant|/deny USER:R|W|X|RX|RW|F, del FILE, tasklist, taskkill /PID PID, Start-Process FILE [ARGS], spawn PARENT_PID FILE [ARGS], sc start|stop|restart SERVICE, netstat, Get-WinEvent')+'\nFile integrity: sha256sum FILE, Get-FileHash FILE. Custody: evidence collect FILE, evidence note FILE "TEXT", evidence handoff FILE ACCOUNT, evidence export FILE NEW-PACKAGE, evidence verify PACKAGE.\nSimulator controls: schedule list|remove ID, quarantine FILE, release FILE, scan, shutdown, reboot, user enable|disable ACCOUNT\nPolicy: policy show, policy load FILE, policy access MODEL [MODEL...], policy protection on|off, policy quarantine-on-execute on|off, policy allowlist on|off|add PATH|remove PATH, policy firewall on|off, policy firewall default-in|default-out allow|deny, policy firewall add ID in|out tcp|udp|icmp|any allow|deny ADDRESS [local-port N] [remote-port N], policy firewall remove ID\nLog search: '+logSearchHelp+(view.fixture.files.some(f=>f.path==='/records/observations.json')?'\nControl review: assess open, assess test CONTROLS, assess save CONTROLS FINDINGS "REASON" PRIOR-DIGEST|-':'');}
      else if (cmd === 'availability' || cmd === 'provider' || cmd === 'overlay' || cmd === 'fabric') {
        count(1, 6);
        output = this.result(this.endpoint[cmd](this.userId, args), value => value);
      }
      else if (cmd === 'assess') {
        count(1, 5);
        output = this.result(this.endpoint.assess(this.userId, args), value => value);
      }
      else if(cmd==='siem'){
        const action=args[0];
        if(action==='help'||action===undefined) output=logSearchHelp;
        else if(action==='find'||action==='save'||action==='run'){
          if(action==='run') count(2); else count(action==='save'?3:2,action==='save'?21:20);
          const destination=action==='save'?this.path(args[2]!):undefined;
          output=this.result(this.endpoint.logSearch(this.userId,action,this.path(args[1]!),args.slice(action==='save'?3:2),destination),value=>value);
        } else if(action==='desk'||action==='detect'||action==='open'||action==='review'||action==='inspect'||action==='report'){
          count(2,24);
          output=this.result(this.endpoint.desk(this.userId,action,this.path(args[1]!),args.slice(2)),value=>value);
        } else throw new Error(logSearchHelp);
      }
      else if(cmd==='whoami'||cmd==='id'){count(0);output=cmd==='id'?`uid=${user.id} groups=${user.groups.join(',')} roles=${user.roles.join(',')} clearance=${user.clearance}`:user.id;}
      else if(cmd==='hostname'){count(0);output=view.fixture.hostname;}
      else if(cmd==='policy'){
        count(1,16);
        if(args[0]==='show'){count(1);output=JSON.stringify(view.fixture.policy,null,2);}
        else if(args[0]==='load'){
          count(2);const file=this.endpoint.read(this.userId,this.path(args[1]!));
          output=file.ok?this.result(this.endpoint.setPolicy(this.userId,JSON.parse(file.value))):this.result(file);
        }else output=this.result(this.endpoint.setPolicy(this.userId,endpointPolicyChange(view.fixture.policy,args,value=>this.path(value))));
      }
      else if(cmd==='user'){
        count(2);if(!['enable','disable'].includes(args[0]!))throw new Error('Use user enable|disable ACCOUNT.');
        output=this.result(this.endpoint.setUserDisabled(this.userId,args[1]!,args[0]==='disable'));
      }
      else if(cmd==='pwd'||cmd==='get-location'){count(0);output=this.cwd;}
      else if(cmd==='cd'||cmd==='set-location'){count(1);const path=this.path(args[0]!),result=this.endpoint.list(this.userId,path);output=this.result(result,()=>{this.cwd=path;return '';});}
      else if(['ls','dir','get-childitem'].includes(cmd)){count(0,1);output=this.result(this.endpoint.list(this.userId,this.path(args[0]??this.cwd)),files=>files.map(f=>`${f.kind==='directory'?'d':'-'}${f.mode.toString(8).padStart(3,'0')} ${f.owner} ${f.group} ${f.path}${f.quarantined?' [quarantined]':''}`).join('\n'));}
      else if(['cat','type','get-content'].includes(cmd)){count(1);output=this.result(this.endpoint.read(this.userId,this.path(args[0]!)),v=>v);}
      else if(cmd==='sha256sum'||cmd==='get-filehash'){
        count(1);
        output=this.result(this.endpoint.hashFile(this.userId,this.path(args[0]!)),file=>
          cmd==='sha256sum' ? file.digest+'  '+file.path : 'Algorithm  Hash  Path\nSHA256  '+file.digest.toUpperCase()+'  '+file.path);
      }
      else if(cmd==='evidence'){
        const action=args[0];
        if(action!=='collect'&&action!=='note'&&action!=='handoff'&&action!=='export'&&action!=='verify') {
          throw new Error('Use evidence collect FILE, note FILE "TEXT", handoff FILE ACCOUNT, export FILE NEW-PACKAGE, or verify PACKAGE.');
        }
        count(action==='collect'||action==='verify'?2:3);
        const detail=action==='export'?this.path(args[2]!):args[2];
        output=this.result(this.endpoint.evidence(this.userId,action,this.path(args[1]!),detail),v=>v);
      }
      else if(cmd==='mkdir'||cmd==='md'){count(1);output=this.result(this.endpoint.mkdir(this.userId,this.path(args[0]!)));}
      else if(cmd==='chown'){
        count(2);const [owner,group,...rest]=args[0]!.split(':');if(rest.length)throw new Error('Use chown USER[:GROUP] FILE.');const path=this.path(args[1]!),file=view.fixture.files.find(f=>f.path===path);if(!file)throw new Error('No such endpoint file.');
        output=this.result(this.endpoint.setFileAccess(this.userId,path,{...file,owner:owner!,group:group??file.group}));
      }
      else if(cmd==='icacls'){
        count(3);if(!['/grant','/deny'].includes(args[1]!.toLowerCase()))throw new Error('Use icacls FILE /grant|/deny USER:R|W|X|RX|RW|F.');
        const [name,permissions,...rest]=args[2]!.split(':'),file=view.fixture.files.find(f=>f.path===this.path(args[0]!));
        if(rest.length||!name||!permissions||!/^(R|W|X|RX|RW|F)$/i.test(permissions)||!file)throw new Error('Use a known file, principal and supported permission set.');
        const principal=view.fixture.users.some(u=>u.id===name)?'user:'+name:view.fixture.groups.includes(name)?'group:'+name:'';if(!principal)throw new Error('Unknown endpoint principal.');
        const values=permissions.toUpperCase(),rights=(['read','write','execute'] as const).filter((_,i)=>values==='F'||values.includes(['R','W','X'][i]!)),acl=file.acl.filter(a=>a.principal!==principal),previous=file.acl.find(a=>a.principal===principal);
        acl.push({principal,allow:args[1]!.toLowerCase()==='/grant'?rights:previous?.allow??[],deny:args[1]!.toLowerCase()==='/deny'?rights:previous?.deny??[]});output=this.result(this.endpoint.setFileAccess(this.userId,file.path,{...file,acl}));
      }
      else if(cmd==='schedule'){
        count(1,2);if(args[0]==='list'&&args.length===1)output=view.fixture.jobs.map(j=>`${j.id} ${j.user} ${j.executable} ${j.enabled?'enabled':'disabled'}`).join('\n');
        else if(args[0]==='remove'&&args.length===2)output=this.result(this.endpoint.removeScheduledJob(this.userId,args[1]!));else throw new Error('Use schedule list or schedule remove ID.');
      }
      else if(cmd==='echo'){
        const at=args.indexOf('>');if(at<0)output=args.join(' ');else{if(at!==args.length-2||args.lastIndexOf('>')!==at)throw new Error('Use echo TEXT > FILE.');output=this.result(this.endpoint.write(this.userId,this.path(args.at(-1)!),args.slice(0,at).join(' ')+'\n'));}
      }else if(cmd==='chmod'){count(2);if(!/^[0-7]{3}$/.test(args[0]!))throw new Error('Use chmod MODE FILE with three octal digits.');output=this.result(this.endpoint.chmod(this.userId,this.path(args[1]!),parseInt(args[0]!,8)));}
      else if(['rm','del','remove-item'].includes(cmd)){count(1);output=this.result(this.endpoint.remove(this.userId,this.path(args[0]!)));}
      else if(['ps','tasklist','get-process'].includes(cmd)){count(0);output='PID PPID USER STATE EXECUTABLE\n'+view.processes.map(p=>`${p.pid} ${p.parent??'-'} ${p.user} ${p.state} ${p.executable}`).join('\n');}
      else if(cmd==='kill'||cmd==='taskkill'||cmd==='stop-process'){
        if(cmd==='taskkill'){count(2);if(args[0]!.toLowerCase()!=='/pid')throw new Error('Use taskkill /PID PID.');}else count(1);
        const value=args.at(-1)!;if(!/^\d{1,9}$/.test(value))throw new Error('A numeric process ID is required.');output=this.result(this.endpoint.kill(this.userId,Number(value)));
      }else if(cmd==='run'||cmd==='start-process'){count(1,33);output=this.result(this.endpoint.execute(this.userId,this.path(args[0]!),args.slice(1)),pid=>`Simulated process ${pid} started.`);}
      else if(cmd==='spawn'){
        count(2,34);if(!/^\d{1,9}$/.test(args[0]!))throw new Error('Use spawn PARENT_PID FILE [ARGS] with a numeric parent process ID.');
        output=this.result(this.endpoint.execute(this.userId,this.path(args[1]!),args.slice(2),Number(args[0]!)),pid=>`Simulated child process ${pid} started.`);
      }
      else if(cmd==='systemctl'||cmd==='sc'||cmd==='service'){
        count(2);const operation=cmd==='service'?args[1]!:args[0]!,name=cmd==='service'?args[0]!:args[1]!;if(!['start','stop','restart'].includes(operation))throw new Error('Use start, stop or restart and a service name.');
        output=this.result(this.endpoint.service(this.userId,name,operation as 'start'|'stop'|'restart'));
      }else if(cmd==='netstat'||cmd==='get-nettcpconnection'){count(0);output='ID PID PROTOCOL LOCAL REMOTE STATE\n'+view.sockets.map(s=>`${s.id} ${s.pid} ${s.protocol} *:${s.localPort} ${s.remote?s.remote.address+':'+s.remote.port:'-'} ${s.state}`).join('\n');}
      else if(cmd==='journalctl'||cmd==='get-winevent'){count(0);output=view.events.slice(-200).map(e=>`${e.sequence} ${formatSimTime(e.at)} ${e.actor} ${e.action} ${e.target} ${e.outcome}: ${e.reason}`).join('\n');if(view.droppedEvents)output=`${view.droppedEvents} older events exceeded the retained event window.\n`+output;}
      else if(cmd==='quarantine'||cmd==='release'){count(1);output=this.result(cmd==='quarantine'?this.endpoint.quarantine(this.userId,this.path(args[0]!)):this.endpoint.releaseQuarantine(this.userId,this.path(args[0]!)));}
      else if(cmd==='scan'){count(0);output=this.result(this.endpoint.scan(this.userId),paths=>`${paths.length} authored threat indicators quarantined.\n${paths.join('\n')}`);}
      else if(cmd==='shutdown'||cmd==='reboot'){count(0);output=this.result(cmd==='shutdown'?this.endpoint.shutdown(this.userId):this.endpoint.restart(this.userId));}
      else throw new Error('Unknown command. Type help for the simulated command set.');
      return {output:output.length>65536?output.slice(0,65536)+'\n[output limit reached]':output,ok:!this.refused};
    }catch(error){return {output:error instanceof Error?error.message:'The simulated command failed.',ok:false};}
  }
}
