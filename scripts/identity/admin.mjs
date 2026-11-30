export async function identityAdmin(base,username,password){
  const url=new URL(base);
  if(url.username||url.password||url.search||url.hash||(url.protocol!=='https:'&&!(url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname))))throw new Error('Identity administration requires HTTPS or a local loopback connection.');
  async function read(response){
    if(response.status===204)return undefined;
    const body=await response.text();if(body.length>2*1024*1024)throw new Error('Identity administration response exceeded its limit.');if(!body)return undefined;
    try{return JSON.parse(body);}catch{throw new Error('Invalid identity administration response.');}
  }
  async function authenticate(){
    const response=await fetch(base+'/realms/master/protocol/openid-connect/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'password',client_id:'admin-cli',username,password})});
    if(!response.ok)throw new Error('Identity operator sign-in failed. Check the local service and operator credentials.');
    const value=await read(response);if(typeof value.access_token!=='string')throw new Error('Identity operator token is missing.');return value.access_token;
  }
  let token=await authenticate();
  return async(method,path,body,{allowMissing=false}={})=>{
    if(!path.startsWith('/realms')||path.includes('..')||path.includes('#'))throw new Error('Invalid identity administration path.');
    const request=()=>fetch(base+'/admin'+path,{method,redirect:'error',signal:AbortSignal.timeout(20000),headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    let result=await request();if(result.status===401){token=await authenticate();result=await request();}
    if(allowMissing&&result.status===404)return undefined;
    // Provider diagnostics can contain credentials or assertions; never echo arbitrary response bodies.
    if(!result.ok)throw new Error(`Identity administration ${method} failed (${result.status}). Inspect the protected operator log.`);
    return read(result);
  };
}
