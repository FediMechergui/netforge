import { z } from 'zod';
import type { Context,Route } from '../server.ts';
import type { Transaction,TenantIdentity } from '../db.ts';
import type { PlatformConfig } from '../config.ts';
import { paginationSchema,parse,uuidSchema } from '../http.ts';
import { changeScormPackage,downloadScorm,exportScorm,launchScorm,listScormPackages,saveScormSettings,scormExportSchema,scormLaunchSchema,scormScore,scormSettings,scormSettingsSchema } from './service.ts';

export function registerScormRoutes({add,school,config}:{add:(route:Route)=>void;school:<T>(ctx:Context,action:(tx:Transaction,actor:TenantIdentity)=>Promise<T>)=>Promise<T>;config:PlatformConfig}){
  const id=(ctx:Context)=>parse(uuidSchema,ctx.params.id);
  add({method:'GET',path:'/api/v1/schools/:tenant/scorm/settings',operation:'scormSettings',handler:ctx=>school(ctx,scormSettings)});
  add({method:'PUT',path:'/api/v1/schools/:tenant/scorm/settings',operation:'saveScormSettings',body:scormSettingsSchema,handler:ctx=>school(ctx,(tx,actor)=>saveScormSettings(tx,actor,config,ctx.request,ctx.body))});
  add({method:'POST',path:'/api/v1/schools/:tenant/assignments/:id/scorm',operation:'exportScormPackage',status:201,body:scormExportSchema,handler:ctx=>school(ctx,(tx,actor)=>exportScorm(tx,actor,config,ctx.request,id(ctx),ctx.body))});
  add({method:'GET',path:'/api/v1/schools/:tenant/assignments/:id/scorm',operation:'listScormPackages',handler:ctx=>school(ctx,(tx,actor)=>{const page=parse(paginationSchema,Object.fromEntries(ctx.url.searchParams));return listScormPackages(tx,actor,id(ctx),page.limit,page.after);})});
  add({method:'PUT',path:'/api/v1/schools/:tenant/scorm/packages/:id',operation:'changeScormPackage',body:z.object({enabled:z.boolean()}).strict(),handler:ctx=>school(ctx,(tx,actor)=>changeScormPackage(tx,actor,ctx.request,id(ctx),(ctx.body as {enabled:boolean}).enabled))});
  add({method:'GET',path:'/api/v1/schools/:tenant/scorm/packages/:id/download',operation:'downloadScormPackage',handler:ctx=>school(ctx,(tx,actor)=>downloadScorm(tx,actor,config,id(ctx)))});
  add({method:'POST',path:'/api/v1/schools/:tenant/scorm/packages/:id/launch',operation:'launchScorm',body:scormLaunchSchema,handler:ctx=>school(ctx,(tx,actor)=>launchScorm(tx,actor,id(ctx),ctx.body))});
  add({method:'GET',path:'/api/v1/schools/:tenant/scorm/launches/:id/score',operation:'scormScore',handler:ctx=>school(ctx,(tx,actor)=>scormScore(tx,actor,config,id(ctx)))});
}
