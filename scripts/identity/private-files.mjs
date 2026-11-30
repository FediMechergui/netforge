import {mkdir} from 'node:fs/promises';
import {userInfo} from 'node:os';
import {execFileSync} from 'node:child_process';

/** Call only for a newly created, owned destination. Never change a caller's existing directory ACL. */
export async function privateDirectory(path,{recursive=false}={}){
  await mkdir(path,{mode:0o700,recursive});
  if(process.platform==='win32'){
    const principal=(process.env.USERDOMAIN?process.env.USERDOMAIN+'\\':'')+userInfo().username;
    execFileSync('icacls',[path,'/inheritance:r','/grant:r',principal+':(OI)(CI)F','SYSTEM:(OI)(CI)F'],{stdio:'ignore',windowsHide:true});
  }
}
