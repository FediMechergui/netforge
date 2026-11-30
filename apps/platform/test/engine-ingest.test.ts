import { describe,it,expect } from 'vitest';
import { zipSync,strToU8 } from 'fflate';
import { checkArchive,importArchive } from '../src/engine/archive.ts';
import { writeNetforge } from '../../../packages/engine/src/io/netforge-file.js';
import { parseTopology } from '../../../packages/engine/src/io/schema.js';
import { contentFixture } from './content-fixture.ts';

describe('school archive ingestion',()=>{
  it('loads a real .netforge archive through the engine validator',()=>{
    const topology=parseTopology(contentFixture().document.topology);
    const archive=writeNetforge({manifest:{format:1,app:'netforge-test',created:'2026-11-25T00:00:00Z',modified:'2026-11-25T00:00:00Z'},topology,configs:{d_1:'hostname R1\n'}});
    expect(importArchive(Buffer.from(archive).toString('base64'))).toMatchObject({seed:7,devices:[{name:'R1'}]});
  });
  it('rejects traversal, Windows paths, duplicate aliases and entry-count bombs even for ignored entries',()=>{
    for(const path of ['../escape','/root','configs/../../escape','C:/target','configs\\target','safe//file'])expect(()=>checkArchive(zipSync({[path]:strToU8('x')}))).toThrow(/path/i);
    expect(()=>checkArchive(zipSync({'README.md':strToU8('a'),'readme.md':strToU8('b')}))).toThrow(/duplicate/);
    const many=Object.fromEntries(Array.from({length:257},(_,i)=>['file'+i,strToU8('x')]));
    expect(()=>checkArchive(zipSync(many))).toThrow(/256/);
  });
  it('caps expansion, rejects CRC damage, lying sizes, encrypted flags and truncated directories',()=>{
    expect(()=>checkArchive(zipSync({'unknown.bin':new Uint8Array(8*1024*1024+1)}))).toThrow(/limits/);
    const archive=zipSync({'README.md':strToU8('a real payload')},{level:0}),bad=archive.slice();bad[40]=bad[40]!^1;
    expect(()=>checkArchive(bad)).toThrow();expect(()=>checkArchive(archive.slice(0,-1))).toThrow();
    const encrypted=archive.slice(),view=new DataView(encrypted.buffer);view.setUint16(6,1,true);
    for(let i=0;i<encrypted.length-4;i++)if(view.getUint32(i,true)===0x02014b50){view.setUint16(i+8,1,true);break;}
    expect(()=>checkArchive(encrypted)).toThrow();
    const compressed=zipSync({'README.md':new Uint8Array(128*1024)}),lying=compressed.slice(),d=new DataView(lying.buffer);
    for(let i=0;i<lying.length-4;i++)if(d.getUint32(i,true)===0x02014b50){d.setUint32(i+24,2,true);break;}
    expect(()=>checkArchive(lying)).toThrow();
  });
});
