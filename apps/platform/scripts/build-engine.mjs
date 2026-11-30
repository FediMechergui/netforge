import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir,readFile,writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root=new URL('../',import.meta.url),out=new URL('dist/',root);
await mkdir(out,{recursive:true});
await build({entryPoints:[fileURLToPath(new URL('src/engine/worker.ts',root))],outfile:fileURLToPath(new URL('engine-worker.mjs',out)),bundle:true,platform:'node',target:'node24',format:'esm',logLevel:'warning'});
await build({entryPoints:[fileURLToPath(new URL('src/engine/grader.ts',root))],outfile:fileURLToPath(new URL('grader.mjs',out)),bundle:true,platform:'node',target:'node24',format:'esm',logLevel:'warning'});
await build({entryPoints:[fileURLToPath(new URL('src/collaboration/runtime-worker.ts',root))],outfile:fileURLToPath(new URL('classroom-worker.mjs',out)),bundle:true,platform:'node',target:'node24',format:'esm',logLevel:'warning',
  alias:{comlink:fileURLToPath(new URL('src/collaboration/comlink-local.ts',root)),'@netforge/engine':fileURLToPath(new URL('../../packages/engine/src/index.ts',root))}});
const digest=createHash('sha256').update(await readFile(new URL('engine-worker.mjs',out))).update(await readFile(new URL('grader.mjs',out))).update(await readFile(new URL('classroom-worker.mjs',out))).digest('hex');
await writeFile(new URL('engine-build.json',out),JSON.stringify({format:2,digest})+'\n');
process.stdout.write(`Platform engine build ${digest}\n`);
