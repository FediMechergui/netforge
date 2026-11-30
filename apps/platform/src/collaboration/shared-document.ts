import * as Y from 'yjs';
import type { Topology } from '../../../../packages/engine/src/contracts/topology.js';
import { canonicalJson } from '../../../../packages/engine/src/sim/lab-checks/core.js';

export interface SharedNote {text:string;x:number;y:number;owner:string;color:'blue'|'amber'|'green'}
interface Candidate {doc:Y.Doc;devices:string[];notes:string[]}
const finite=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<=1_000_000;
function record(value:unknown):value is Record<string,unknown>{return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype;}
const same=(a:unknown,b:unknown)=>canonicalJson(a??null)===canonicalJson(b??null);
export class SharedDocument {
  doc=new Y.Doc();private candidate:Candidate|undefined;
  load(bytes:Uint8Array|undefined,topology:Topology){
    if(bytes){if(bytes.length>4*1024*1024)throw new Error('The shared document is too large.');Y.applyUpdate(this.doc,bytes);}
    this.sync(topology);this.validate(this.doc,topology);
    // A new room epoch cannot accept old peer updates. Retain the visible notes and compact historical structs.
    const notes=[...this.doc.getMap<SharedNote>('notes')];this.doc.destroy();this.doc=new Y.Doc();
    this.doc.transact(()=>{for(const [id,note] of notes)this.doc.getMap('notes').set(id,note);},'server');this.sync(topology);
  }
  encode(){const bytes=Y.encodeStateAsUpdate(this.doc);if(bytes.length>4*1024*1024)throw new Error('The shared document reached its history limit. Save a checkpoint and start a new session.');return bytes;}
  sync(topology:Topology){
    const publicTopology={...topology};delete publicTopology.lab;
    this.doc.transact(()=>{
      const layout=this.doc.getMap<{x:number;y:number}>('layout'),known=new Set(topology.devices.map(d=>d.id));
      for(const id of layout.keys())if(!known.has(id))layout.delete(id);
      for(const device of topology.devices){const position={x:device.position.logical[0],y:device.position.logical[1]};if(!same(layout.get(device.id),position))layout.set(device.id,position);}
      const source=this.doc.getMap('topology');if(!same(source.get('value'),publicTopology))source.set('value',publicTopology);
    },'server');
  }
  private validate(doc:Y.Doc,topology:Topology){
    for(const key of doc.share.keys())if(!['layout','notes','topology'].includes(key))throw new Error('Unknown shared document section.');
    const layout=doc.getMap('layout'),notes=doc.getMap('notes'),source=doc.getMap('topology'),devices=new Set(topology.devices.map(d=>d.id));
    if(layout.size>200||notes.size>100||source.size!==1)throw new Error('The shared document exceeds its item limits.');
    for(const [id,value] of layout){if(!devices.has(id)||!record(value)||Object.keys(value).sort().join(',')!=='x,y'||!finite(value.x)||!finite(value.y))throw new Error('A shared position must name an existing device and finite coordinates.');}
    for(const [id,value] of notes){
      if(!/^[a-zA-Z0-9_-]{1,100}$/.test(id)||!record(value)||Object.keys(value).sort().join(',')!=='color,owner,text,x,y'||typeof value.text!=='string'||value.text.length>4000||typeof value.owner!=='string'||!finite(value.x)||!finite(value.y)||!['blue','amber','green'].includes(String(value.color)))throw new Error('A shared note contains unsupported fields or exceeds its limits.');
    }
    if(Y.encodeStateAsUpdate(doc).length>4*1024*1024)throw new Error('The shared document is too large.');
  }
  prepare(update:Uint8Array,topology:Topology){
    if(update.length>64*1024)throw new Error('A shared edit is too large.');
    this.candidate?.doc.destroy();this.candidate=undefined;
    const doc=new Y.Doc();
    try{
      Y.applyUpdate(doc,this.encode());Y.applyUpdate(doc,update);this.validate(doc,topology);
      if(!same(doc.getMap('topology').get('value'),this.doc.getMap('topology').get('value')))throw new Error('Device configuration and cables must be changed through the shared simulator.');
      const oldLayout=this.doc.getMap('layout'),layout=doc.getMap('layout'),oldNotes=this.doc.getMap<SharedNote>('notes'),notes=doc.getMap<SharedNote>('notes');
      const devices=[...new Set([...oldLayout.keys(),...layout.keys()])].filter(id=>!same(oldLayout.get(id),layout.get(id)));
      if(devices.some(id=>!layout.has(id)))throw new Error('Remove devices through the simulator, not the layout map.');
      const changed=[...new Set([...oldNotes.keys(),...notes.keys()])].filter(id=>!same(oldNotes.get(id),notes.get(id)));
      this.candidate={doc,devices,notes:changed};return {devices,notes:changed.map(id=>({id,owner:oldNotes.get(id)?.owner??null}))};
    }catch(error){doc.destroy();throw error;}
  }
  commit(user:string,manage:boolean){
    const candidate=this.candidate;if(!candidate)throw new Error('Prepare a shared edit first.');
    const oldNotes=this.doc.getMap<SharedNote>('notes'),notes=candidate.doc.getMap<SharedNote>('notes');
    for(const id of candidate.notes){const previous=oldNotes.get(id);if(previous&&previous.owner!==user&&!manage)throw new Error('Only a note’s author or the instructor can change it.');}
    candidate.doc.transact(()=>{for(const id of candidate.notes){const value=notes.get(id);if(value)notes.set(id,{...value,owner:oldNotes.get(id)?.owner??user});}},'server');
    const positions=candidate.devices.map(device=>({device,...candidate.doc.getMap<{x:number;y:number}>('layout').get(device)!}));
    this.doc.destroy();this.doc=candidate.doc;this.candidate=undefined;return positions;
  }
  destroy(){this.candidate?.doc.destroy();this.doc.destroy();}
}
