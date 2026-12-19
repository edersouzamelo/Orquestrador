'use strict';
// Only sanitized data arrives on stdin. No raw snapshot, credentials,
// connector, shell, network, tool, provider selector, or writable volume.
const {createSimulationClient}=require('../orq-planner/client');
const {anchor,officialSimulation}=require('../orq-planner/pilot');
const MAX=12*1024;
function fail(code){process.stdout.write(JSON.stringify({ok:false,code,mode:'simulation',cost:{currency:'USD',amount:0,kind:'simulated-zero'}}));}
(async()=>{
  const chunks=[];let size=0;
  for await(const chunk of process.stdin){
    size+=chunk.length;
    if(size>MAX){fail('INPUT_LIMIT_EXCEEDED');return;}
    chunks.push(chunk);
  }
  try{
    const serialized=Buffer.concat(chunks).toString('utf8');
    if(Buffer.byteLength(serialized)!==size){fail('INVALID_CONTEXT');return;}
    const context=JSON.parse(serialized);
    if(JSON.stringify(context)!==serialized){fail('INVALID_CONTEXT');return;}
    const client=createSimulationClient({anchor,simulate:officialSimulation});
    const result=await client.plan({context,serialized});
    process.stdout.write(JSON.stringify(result));
  }catch{fail('ISOLATED_PLANNER_REJECTED');}
})().catch(()=>fail('ISOLATED_PLANNER_REJECTED'));
