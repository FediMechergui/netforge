import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { WebSocketServer,type WebSocket } from 'ws';
import { ApiError } from './errors.ts';
import { archiveRuntime } from './runtime-archive.ts';
import { authenticate,checkOrigin,type SessionIdentity } from './sessions.ts';
import { createPool,withTenant } from './db.ts';
import { readConfig,type PlatformConfig } from './config.ts';
import { json,parse,uuidSchema } from './http.ts';
import { roomAccess } from './collaboration/access.ts';
import { ClassroomRoom,sendPeer,type Peer } from './collaboration/room.ts';
import { parseRoomInput } from './collaboration/input.ts';
import { decodeRoom } from '../../web/src/classroom/room-protocol.ts';
import { classroomQueueUrl,startActionDispatcher } from './collaboration/action-dispatcher.ts';

/** Only this service owns live simulations. The HTTP API and clients cannot advance them independently. */
export function createCollaborationServer(config:PlatformConfig,pool:pg.Pool,maxRooms=8,queuePool?:pg.Pool){
  if(!Number.isInteger(maxRooms)||maxRooms<1||maxRooms>128)throw new Error('NETFORGE_MAX_ROOMS must be between 1 and 128.');
  const rooms=new Map<string,Promise<ClassroomRoom>>(),connections=new Set<Peer&{socket:WebSocket}>();let upgrading=0,closing=false;
  async function acquire(tenant:string,id:string,identity:SessionIdentity){
    const key=tenant+':'+id;let pending=rooms.get(key);
    if(!pending){
      if(closing||rooms.size>=maxRooms)throw new ApiError(503,'room_capacity','All shared simulation slots are occupied. Close an idle session or wait for a slot.');
      const room=new ClassroomRoom(tenant,id,pool,config,()=>{if(rooms.get(key)===pending)rooms.delete(key);});
      pending=room.open(identity).then(()=>room).catch(error=>{if(rooms.get(key)===pending)rooms.delete(key);throw error;});rooms.set(key,pending);
    }
    return pending;
  }
  const dispatcher=queuePool?startActionDispatcher(queuePool,pool,acquire):undefined;
  const sockets=new WebSocketServer({noServer:true,maxPayload:9*1024*1024,perMessageDeflate:false,clientTracking:true});
  const server=createServer((request,response)=>{void(async()=>{
    if(request.url==='/health/live'){json(response,200,{status:'ok'});return;}
    if(request.url==='/health/ready'){try{await pool.query('SELECT workspace_id FROM collaboration_rooms LIMIT 0');const ready=!closing&&(!dispatcher||dispatcher.healthy());json(response,ready?200:503,{status:ready?'ready':'unavailable',rooms:rooms.size});}catch{json(response,503,{status:'unavailable'});}return;}
    json(response,404,{error:{code:'not_found',message:'Use the shared-session WebSocket endpoint.'}});
  })();});
  server.headersTimeout=10_000;server.requestTimeout=15_000;server.maxHeadersCount=80;
  server.on('upgrade',(request,socket,head)=>{
    if(closing||upgrading>=32){socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');return;}
    upgrading++;socket.on('error',()=>{});const deadline=setTimeout(()=>socket.destroy(),35_000);
    void(async()=>{
      checkOrigin(request,config);
      if(request.headers.host!==new URL(config.publicOrigin).host)throw new ApiError(400,'host_refused','Use the configured school address.');
      const url=new URL(request.url??'/',config.publicOrigin),match=/^\/collaboration\/v1\/schools\/([^/]+)\/workspaces\/([^/]+)$/.exec(url.pathname);
      if(!match||url.search||request.headers['sec-websocket-protocol']!=='netforge.room.v1')throw new ApiError(400,'room_endpoint','Use a supported shared workspace connection.');
      const tenant=parse(uuidSchema,match[1]),id=parse(uuidSchema,match[2]),identity=await authenticate(pool,request,config);
      await withTenant(pool,identity,tenant,async(tx,actor)=>{await roomAccess(tx,actor,id);});
      if([...connections].filter(peer=>peer.identity.userId===identity.userId).length>=8)throw new ApiError(429,'connection_limit','Close another shared tab before opening a ninth connection.');
      const room=await acquire(tenant,id,identity);if(socket.destroyed)return;clearTimeout(deadline);
      sockets.handleUpgrade(request,socket,head,ws=>{
        const peer:Peer&{socket:WebSocket}={id:randomUUID(),identity,socket:ws,view:{id:'',user:identity.userId,name:identity.displayName,instructor:false,editing:false,selected:null,cursor:null},policy:{canEdit:false,canManage:false,frozen:true,closed:true,liveFeedback:false,takeover:null,assigned:{}},sessions:new Map(),captures:new Set(),lastSeen:Date.now(),pending:0,window:Date.now(),messages:0,bytes:0};peer.view.id=peer.id;connections.add(peer);
        ws.on('error',()=>{});ws.on('close',()=>{connections.delete(peer);void room.enqueue(async()=>{room.remove(peer);}).catch(()=>{});});
        ws.on('pong',()=>{peer.lastSeen=Date.now();});
        // Enqueue joining first; even a client sending immediately cannot precede authorization and hello.
        void room.enqueue(()=>room.join(peer)).catch(()=>ws.close(1008,'Workspace access changed or the room is full.'));
        ws.on('message',(data,binary)=>{
          if(binary){ws.close(1003,'Send JSON protocol messages.');return;}
          const now=Date.now();if(now-peer.window>=10_000){peer.window=now;peer.messages=0;peer.bytes=0;}
          const bytes=Array.isArray(data)?Buffer.concat(data):Buffer.isBuffer(data)?data:Buffer.from(data);
          peer.messages++;peer.bytes+=bytes.length;
          if(peer.messages>200||peer.bytes>20*1024*1024||peer.pending>=20){ws.close(1008,'Shared connection rate limit exceeded.');return;}
          let input:ReturnType<typeof parseRoomInput>;
          try{input=parseRoomInput(decodeRoom(bytes.toString()));}catch(error){sendPeer(peer,{type:'notice',message:error instanceof ApiError?error.message:'Invalid shared-session message.'});ws.close(1008,'Invalid shared-session message.');return;}
          peer.pending++;void room.enqueue(()=>room.message(peer,input)).catch(error=>room.report(peer,input,error)).finally(()=>{peer.pending--;});
        });
      });
    })().catch(error=>{const code=error instanceof ApiError?error.status:503;if(!socket.destroyed)socket.end(`HTTP/1.1 ${code} Connection Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);}).finally(()=>{clearTimeout(deadline);upgrading--;});
  });
  const ping=setInterval(()=>{for(const peer of connections){if(Date.now()-peer.lastSeen>35_000)peer.socket.terminate();else if(peer.socket.readyState===1)peer.socket.ping();}},10_000);ping.unref();
  async function close(){closing=true;clearInterval(ping);await dispatcher?.close();for(const pending of [...rooms.values()])try{await (await pending).close();}catch{}for(const peer of connections)peer.socket.terminate();sockets.close();await new Promise<void>(done=>server.close(()=>done()));}
  return {server,close,rooms};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const config=readConfig(),pool=createPool(config.databaseUrl),port=Number(process.env.NETFORGE_COLLABORATION_PORT??4001);let queue:pg.Pool|undefined;
  try{
    if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid collaboration port.');
    const role=await pool.query<{rolsuper:boolean;rolbypassrls:boolean}>('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user');
    if(role.rows[0]?.rolsuper||role.rows[0]?.rolbypassrls)throw new Error('The collaboration account must enforce row security.');
    await archiveRuntime(pool,config);
    queue=createPool(classroomQueueUrl(config));const queueRole=await queue.query<{current_user:string;rolsuper:boolean;rolbypassrls:boolean}>('SELECT current_user,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user');
    if(queueRole.rows[0]?.current_user!=='netforge_collaboration'||queueRole.rows[0]?.rolsuper||queueRole.rows[0]?.rolbypassrls)throw new Error('The classroom queue account must be restricted.');
    if(!(await queue.query<{allowed:boolean}>("SELECT has_function_privilege(current_user,'claim_classroom_action()','EXECUTE') AS allowed")).rows[0]?.allowed)throw new Error('Classroom queue migrations or grants are missing.');
    const service=createCollaborationServer(config,pool,Number(process.env.NETFORGE_MAX_ROOMS??8),queue);service.server.listen(port,config.bind,()=>process.stdout.write(`NetForge shared classrooms listening on ${config.bind}:${port}\n`));
    let stopped=false;const stop=()=>{if(stopped)return;stopped=true;void service.close().finally(()=>Promise.all([pool.end(),queue!.end()]));};process.on('SIGTERM',stop);process.on('SIGINT',stop);
  }catch{await pool.end();await queue?.end();process.stderr.write('Shared classroom startup failed. Check database role, migration and room configuration.\n');process.exitCode=1;}
}
