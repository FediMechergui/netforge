import { readFile } from 'node:fs/promises';
import { engineOperation } from './operations.ts';
import { gradeOutput } from './grade-output.ts';

const identity=JSON.parse(await readFile(new URL('./engine-build.json',import.meta.url),'utf8')) as {digest:string};
if(process.argv[2]==='--identity'){
  process.stdout.write(JSON.stringify(identity)+'\n');
}else{
  try{
    const chunks:Buffer[]=[];let size=0;
    for await(const value of process.stdin){const chunk=Buffer.from(value);if((size+=chunk.length)>24*1024*1024)throw new Error('input_limit');chunks.push(chunk);}
    const request=JSON.parse(Buffer.concat(chunks).toString('utf8')) as {engineBuild:string;input:unknown};
    if(request.engineBuild!==identity.digest)throw new Error('build_mismatch');
    const interim=await engineOperation('staticGrade',request.input);
    process.stdout.write(gradeOutput('static',interim));
    const result=await engineOperation('grade',request.input);
    process.stdout.write(gradeOutput('final',result));
  }catch{
    // Configurations may contain credentials. Error text and stack traces never leave the job container.
    process.stdout.write(JSON.stringify({phase:'failed',code:'invalid_or_unreplayable_input'})+'\n');process.exitCode=2;
  }
}
