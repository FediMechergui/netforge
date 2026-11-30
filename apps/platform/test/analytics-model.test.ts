import {describe,it,expect} from 'vitest';
import {bkt,discrimination,quantiles,DEFAULT_BKT} from '../src/analytics/model.ts';
import {commandFamily,commandObservations,pendingCliInput} from '../src/analytics/commands.ts';
import type {CliSessionView} from '../../../packages/engine/src/contracts/cli.ts';

describe('declared learning estimates',()=>{
  it('applies Bayes evidence before learning, retains a labelled prior without evidence, and stays finite',()=>{
    expect(bkt([])).toMatchObject({probability:.2,observations:0,calibrated:false,parameters:DEFAULT_BKT});
    expect(bkt([true]).probability).toBeCloseTo(.5764705882352941,12);
    expect(bkt([false]).probability).toBeCloseTo(.1272727272727273,12);
    expect(bkt([false,true]).probability).not.toBeCloseTo(bkt([true,false]).probability,5);
    for(const pattern of [Array(10000).fill(true),Array(10000).fill(false),Array.from({length:10000},(_,i)=>i%2===0)]){const p=bkt(pattern).probability;expect(Number.isFinite(p)).toBe(true);expect(p).toBeGreaterThanOrEqual(0);expect(p).toBeLessThanOrEqual(1);}
    for(const parameters of [{...DEFAULT_BKT,learn:0},{...DEFAULT_BKT,prior:NaN},{...DEFAULT_BKT,guess:.9},{...DEFAULT_BKT,slip:undefined}])expect(()=>bkt([true],parameters as typeof DEFAULT_BKT)).toThrow('probabilities');
  });
  it('declines underpowered or constant discrimination estimates and measures positive and negative associations',()=>{
    expect(discrimination([{item:1,other:2}]).value).toBeNull();
    expect(discrimination(Array.from({length:5},(_,i)=>({item:1,other:i}))).value).toBeNull();
    expect(discrimination(Array.from({length:5},(_,i)=>({item:i,other:2*i+4}))).value).toBeCloseTo(1);
    expect(discrimination(Array.from({length:5},(_,i)=>({item:i,other:5-i}))).value).toBeCloseTo(-1);
    expect(quantiles([40,10,30,20])).toMatchObject({count:4,min:10,p25:17.5,median:25,p75:32.5,max:40});expect(quantiles([]).median).toBeNull();
  });
});
describe('learning command data minimization',()=>{
  it('records fixed command families without arguments, output or interactive answers',()=>{
    expect(commandFamily('username student secret AccountSecret')).toBe('username');expect(commandFamily('banner motd Private student name')).toBe('banner');
    expect(commandFamily('no ip address 192.168.10.22 255.255.255.0')).toBe('no ip address');expect(commandFamily('UnknownStudentSecret')).toBe('unrecognized command');
    expect(commandFamily('show running-config',true)).toBe('interactive response');
    const result=commandObservations('configure',['device',['hostname PrivateName']],{lines:[{line:'hostname PrivateName',output:'Private output',error:{message:'Invalid input PrivateName'}},{line:'password OtherSecret',skipped:true}]});
    expect(result).toEqual([{label:'hostname',error:'syntax'}]);expect(JSON.stringify(result)).not.toContain('Private');
  });
  it('also masks forwarded SSH/telnet input and bounds cyclic remote-session references',()=>{
    const sessions=[{id:'local',remote:'remote'},{id:'remote',input:{kind:'secret'}}] as CliSessionView[];
    expect(pendingCliInput(sessions,'local')).toBe(true);
    expect(pendingCliInput([{id:'a',remote:'b'},{id:'b',remote:'a'}] as CliSessionView[],'a')).toBe(false);
  });
});
