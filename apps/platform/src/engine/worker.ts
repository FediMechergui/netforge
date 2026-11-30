import { parentPort,workerData } from 'node:worker_threads';
import { engineOperation } from './operations.ts';

if(!parentPort)throw new Error('Engine validation requires a worker.');
try{parentPort.postMessage({ok:true,result:await engineOperation(workerData.operation,workerData.input)});}
catch(error){parentPort.postMessage({ok:false,message:error instanceof Error?error.message.slice(0,2000):'The engine rejected this document.'});}
