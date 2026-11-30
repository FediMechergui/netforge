export function contentFixture(){
  const topology={schema:'netforge.topology/1.1',seed:7,devices:[{id:'d_1',type:'router.nf2911',name:'R1',position:{logical:[0,0]},config:'hostname R1\n'}],links:[]};
  return {
    document:{format:'netforge.lab/1',meta:{name:'school-hostname',version:1,title:'Name the router',seed:7,instructions:'# Set the router name\nConfigure the hostname to Campus.'},topology,
      tasks:[{id:'hostname',title:'Router name',description:'Name this router Campus.',points:10,assertions:[{kind:'config',device:'R1',path:'hostname',equals:'Campus'}]}],solution:{R1:['hostname Campus']}},
    solution:{...topology,devices:[{...topology.devices[0]!,config:'hostname Campus\n'}]},
    labType:'guided',objectives:[{id:'device-identity',description:'Configure a router identity.'}],manualRubric:[],attachments:[],hints:[{id:'first',task:'hostname',text:'Use the hostname command in configuration mode.',penalty:1}],difficulty:'beginner',estimatedMinutes:5,
  };
}
