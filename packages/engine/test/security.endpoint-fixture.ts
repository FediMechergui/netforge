import type {EndpointFixture,EndpointFile,EndpointOs} from '../src/contracts/security.js';
import {SEC} from '../src/contracts/time.js';

export function endpointFixture(os:EndpointOs='linux'):EndpointFixture{
  const path=(p:string)=>os==='windows'?'C:'+p:p;
  const file=(p:string,kind:'file'|'directory',mode:number,owner='root',content=''):EndpointFile=>({path:path(p),kind,owner,group:'users',mode,classification:0,content,acl:[],quarantined:false});
  return {
    format:'netforge.endpoint/1',os,hostname:'workstation-01',groups:['admins','users'],
    users:[
      {id:'root',name:'Administrator',groups:['admins','users'],roles:['admin'],clearance:3,administrator:true,disabled:false,attributes:{department:'operations'}},
      {id:'alice',name:'Alice',groups:['users'],roles:['analyst'],clearance:1,administrator:false,disabled:false,attributes:{department:'soc'}},
      {id:'bob',name:'Bob',groups:['users'],roles:['reader'],clearance:0,administrator:false,disabled:false,attributes:{department:'sales'}},
    ],
    files:[file('/','directory',0o755),file('/bin','directory',0o755),file('/docs','directory',0o777),file('/bin/report','file',0o755,'root','fixture report executable'),file('/bin/web','file',0o755,'root','fixture web service'),{...file('/bin/bad','file',0o755,'root','fixture threat; no host executable'),threat:'fixture-ransomware'},file('/docs/notes.txt','file',0o600,'alice','Original learner notes.'),{...file('/docs/secret.txt','file',0o644,'root','Fixture classified record'),classification:2}],
    policy:{accessModels:['dac'],roleRules:[],attributeRules:[],applicationAllowlist:{enabled:false,paths:[]},firewall:{enabled:false,defaultIn:'deny',defaultOut:'allow',rules:[]},protection:{enabled:false,quarantineOnExecute:true}},
    services:[{id:'web',executable:path('/bin/web'),user:'root',arguments:[],enabled:true,listen:{protocol:'tcp',port:8080}}],
    jobs:[{id:'report',user:'alice',executable:path('/bin/report'),arguments:[],at:5*SEC,interval:5*SEC,runs:3,enabled:true}],
  };
}
