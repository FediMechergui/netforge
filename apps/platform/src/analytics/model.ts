/** Four-parameter Bayesian knowledge tracing; parameters are declared assumptions, not fitted certification scores. */
export interface BktParameters {prior:number;learn:number;guess:number;slip:number}
export const DEFAULT_BKT:Readonly<BktParameters>=Object.freeze({prior:0.2,learn:0.1,guess:0.2,slip:0.1});
export function bkt(observations:readonly boolean[],parameters:BktParameters=DEFAULT_BKT){
  if(['prior','learn','guess','slip'].some(key=>{const value=parameters[key as keyof BktParameters];return !Number.isFinite(value)||value<=0||value>=1;})||parameters.guess+parameters.slip>=1)throw new Error('BKT parameters must be probabilities with guess + slip below one.');
  let probability=parameters.prior;
  for(const correct of observations){
    const known=probability*(correct?1-parameters.slip:parameters.slip);
    const unknown=(1-probability)*(correct?parameters.guess:1-parameters.guess);
    const posterior=known/(known+unknown);probability=posterior+(1-posterior)*parameters.learn;
  }
  return {probability,observations:observations.length,parameters:{...parameters},model:'BKT-4/no-forgetting/v1' as const,calibrated:false as const};
}
export function quantiles(values:readonly number[]){
  if(values.some(value=>!Number.isFinite(value)||value<0))throw new Error('Time observations must be finite and nonnegative.');
  const sorted=[...values].sort((a,b)=>a-b);
  const percentile=(fraction:number)=>{if(!sorted.length)return null;const index=(sorted.length-1)*fraction,low=Math.floor(index);return sorted[low]!+(sorted[Math.min(low+1,sorted.length-1)]!-sorted[low]!)*(index-low);};
  return {count:sorted.length,min:sorted[0]??null,p25:percentile(.25),median:percentile(.5),p75:percentile(.75),p90:percentile(.9),max:sorted.at(-1)??null};
}
/** Corrected item-total correlation excludes the item from the comparison score and reports insufficient samples. */
export function discrimination(rows:readonly {item:number;other:number}[]){
  if(rows.some(row=>!Number.isFinite(row.item)||!Number.isFinite(row.other)))throw new Error('Score observations must be finite.');
  if(rows.length<5)return {value:null,count:rows.length,reason:'At least five learners with this task and other scored tasks are required.'};
  const meanX=rows.reduce((sum,row)=>sum+row.item,0)/rows.length,meanY=rows.reduce((sum,row)=>sum+row.other,0)/rows.length;
  let cross=0,x=0,y=0;for(const row of rows){const dx=row.item-meanX,dy=row.other-meanY;cross+=dx*dy;x+=dx*dx;y+=dy*dy;}
  if(x===0||y===0)return {value:null,count:rows.length,reason:'The scores do not vary enough to estimate discrimination.'};
  return {value:Math.max(-1,Math.min(1,cross/Math.sqrt(x*y))),count:rows.length,reason:null};
}
