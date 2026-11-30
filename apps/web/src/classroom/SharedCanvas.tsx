import { useStore } from '../store/store';
import { useSharedRoom } from './room-state';
export function SharedCanvas(){
  const room=useSharedRoom(),camera=useStore(s=>s.camera),devices=useStore(s=>s.snapshot?.devices);if(!room.client||!room.state)return null;
  const transform=(x:number,y:number)=>({transform:`translate(${x*camera.zoom+camera.x}px,${y*camera.zoom+camera.y}px)`});
  return <div className="shared-canvas-layer" aria-hidden="true">{room.state.peers.filter(p=>p.id!==room.client!.peer&&p.cursor).map(peer=><div key={peer.id} className="shared-cursor" style={transform(peer.cursor!.x,peer.cursor!.y)}><svg width="14" height="19" viewBox="0 0 14 19"><path d="M1 1v15l4-4 4 6 3-2-4-6h5z" fill="currentColor"/></svg><span>{peer.name}</span></div>)}
    {room.notes.map(note=><span key={note.id} className="shared-canvas-note" style={transform(note.x,note.y)}>{note.text}</span>)}
    {room.state.leases.map(lease=>{const device=devices?.find(d=>d.id===lease.device);return device?<span key={lease.device} className="shared-device-owner" style={transform(device.position.x+25,device.position.y-45)}>{lease.name}</span>:null;})}
  </div>;
}
