/** Standalone SCORM 1.2 adapter shipped inside the exported ZIP. No school credentials enter this page. */
export function startScorm(config){
  const status=document.getElementById('status'),error=document.getElementById('error'),open=document.getElementById('open'),finishButton=document.getElementById('finish');
  if(!config||typeof config.origin!=='string'||config.lmsOrigin!==location.origin||typeof config.school!=='string'||typeof config.packageId!=='string'||!Number.isInteger(config.mastery)||config.mastery<0||config.mastery>100)throw new Error('Open this package from the LMS origin approved by your school.');
  const schoolOrigin=new URL(config.origin).origin;if(schoolOrigin!==config.origin)throw new Error('The package school address is invalid.');
  const required=['LMSInitialize','LMSFinish','LMSGetValue','LMSSetValue','LMSCommit','LMSGetLastError'];
  function findApi(){
    const roots=[window];try{if(window.opener)roots.push(window.opener);}catch{}
    for(const root of roots){let current=root;for(let depth=0;depth<12;depth++){
      try{if(current.API&&required.every(name=>typeof current.API[name]==='function'))return current.API;if(current.parent===current)break;current=current.parent;}catch{break;}
    }}return null;
  }
  const api=findApi();if(!api)throw new Error('The SCORM 1.2 API is unavailable. Launch this activity inside your LMS.');
  let child=null,nonce='',ended=false,graded=false,initialized=false,lastScore,closedReported=false;
  const started=Date.now();
  function problem(cause){error.hidden=false;error.textContent=cause instanceof Error?cause.message:String(cause);}
  function call(name,...args){
    let result;try{result=api[name](...args);}catch{throw new Error('The LMS could not process '+name+'. Reopen the activity if the connection was lost.');}
    if(String(result)!=='true'){let code='';try{code=String(api.LMSGetLastError());}catch{}throw new Error('The LMS did not accept '+name+( /^\d{1,4}$/.test(code)?' (code '+code+')':'')+'. Your school workspace is retained.');}
  }
  function sessionTime(){const seconds=Math.min(35999999,Math.max(0,Math.floor((Date.now()-started)/1000))),hours=Math.floor(seconds/3600),minutes=Math.floor(seconds%3600/60);return String(hours).padStart(4,'0')+':'+String(minutes).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0')+'.00';}
  function commit(){call('LMSSetValue','cmi.core.session_time',sessionTime());call('LMSCommit','');}
  function receipt(ok,message){if(child&&!child.closed)child.postMessage({type:'netforge.scorm.receipt',nonce,ok,...(message?{message}:{})},schoolOrigin);}
  function end(){
    if(ended||!initialized)return;call('LMSSetValue','cmi.core.exit',graded?'':'suspend');commit();call('LMSFinish','');ended=true;open.disabled=true;finishButton.disabled=true;
    status.textContent='LMS session finished. Your school workspace remains available.';error.hidden=true;
    if(child&&!child.closed)child.postMessage({type:'netforge.scorm.ended',nonce},schoolOrigin);
  }
  try{
    call('LMSInitialize','');initialized=true;
    const previous=String(api.LMSGetValue('cmi.core.lesson_status'));if(!['passed','failed','completed','incomplete'].includes(previous))call('LMSSetValue','cmi.core.lesson_status','incomplete');
    const raw=String(api.LMSGetValue('cmi.core.score.raw'));if(raw.trim()&&Number.isFinite(Number(raw))){lastScore=Number(raw);graded=['passed','failed','completed'].includes(previous);}
    call('LMSSetValue','cmi.core.lesson_location','netforge:'+config.packageId);commit();
    open.disabled=false;finishButton.disabled=false;status.textContent=graded?'LMS connected. Previously saved score: '+lastScore+'%. Open the assignment to continue.':'LMS connected. Open your school assignment to begin.';
  }catch(cause){problem(cause);if(initialized)try{api.LMSFinish('');}catch{}ended=true;return;}
  open.addEventListener('click',()=>{
    if(ended)return;if(child&&!child.closed){child.focus();return;}
    nonce=crypto.randomUUID();const url=new URL('/classroom',schoolOrigin);url.search=new URLSearchParams({school:config.school,scorm:config.packageId,scorm_origin:config.lmsOrigin,scorm_nonce:nonce}).toString();
    child=window.open(url.href,'netforge-scorm-'+nonce,'popup=false');closedReported=false;
    if(!child){problem(new Error('Allow pop-ups for this LMS, then open the school assignment again.'));return;}
    error.hidden=true;status.textContent='Assignment opened. Sign in with your enrolled school account and keep this LMS page open.';
  });
  const onMessage=event=>{
    if(ended||event.origin!==schoolOrigin||event.source!==child||!event.data||event.data.type!=='netforge.scorm'||event.data.nonce!==nonce)return;
    const data=event.data;
    if(data.state==='graded'){
      if(typeof data.score!=='number'||!Number.isFinite(data.score)||data.score<0||data.score>100)return;
      try{
        call('LMSSetValue','cmi.core.score.min','0');call('LMSSetValue','cmi.core.score.max','100');call('LMSSetValue','cmi.core.score.raw',String(data.score));
        call('LMSSetValue','cmi.core.lesson_status',data.score>=config.mastery?'passed':'failed');
        call('LMSSetValue','cmi.suspend_data',JSON.stringify({format:1,package:config.packageId,score:data.score}));commit();
        graded=true;lastScore=data.score;status.textContent='Reviewed score saved to the LMS: '+data.score+'%. Use Finish LMS session when you are done.';error.hidden=true;receipt(true);
      }catch(cause){problem(cause);receipt(false,'The LMS could not save the grade. Keep this page open and retry from the school assignment.');}
    }else if(data.state==='disconnected'){
      child=null;status.textContent='The school connection ended. Reopen the assignment to reconnect, or finish this LMS session.';
    }else if(data.state==='ready'||data.state==='pending'||data.state==='withheld'){
      if(!graded)status.textContent=data.state==='withheld'?'Your instructor has not released the grade. It will remain in your school until release.':data.state==='pending'?'School account connected. Complete the assignment and wait for grading or instructor review.':'School account connected. Work on the assignment in its window.';
    }
  };
  window.addEventListener('message',onMessage);
  finishButton.addEventListener('click',()=>{try{end();}catch(cause){problem(cause);}});
  const timer=setInterval(()=>{if(ended){clearInterval(timer);return;}if(child&&child.closed&&!closedReported){closedReported=true;status.textContent=graded?'Score saved: '+lastScore+'%. Finish this LMS session or reopen the assignment.':'The assignment window closed. Reopen it to continue or finish this LMS session.';}},1000);
  window.addEventListener('pagehide',()=>{clearInterval(timer);window.removeEventListener('message',onMessage);try{end();}catch{}},{once:true});
}
