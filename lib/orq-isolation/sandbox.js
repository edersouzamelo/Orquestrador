'use strict';

// Linux offline proof only. Fail closed if any required isolation control is
// unavailable. No fallback to unrestricted execution. Trusted JS only.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {collectThroughGate}=require('./read-gate');
const ROOT=path.resolve(__dirname,'../..');
const FILES=Object.freeze([
  'lib/orq-isolation/deny-network.py','lib/orq-isolation/worker.js',
  'lib/orq-context/collector.js','lib/orq-context/pilot.js',
  'lib/orq-planner/client.js','lib/orq-planner/pilot.js','lib/orq-planner/schema.js'
]);
const WORKER='/app/lib/orq-isolation/worker.js';
// Fixed local host dependencies from the verified Linux x64 proof environment.
// No caller-controlled binary, mount, env, entrypoint, or command string.
const BWRAP='/usr/bin/bwrap',PYTHON='/usr/bin/python3',PYLIB='/usr/lib/python3.13';
function fail(code){const e=new Error(code);e.code=code;throw e;}
function invoke(stage,entry,input){
  if(process.platform!=='linux'||process.arch!=='x64'||!fs.existsSync(BWRAP)||!fs.existsSync(PYTHON)||!fs.existsSync(PYLIB))fail('ISOLATION_UNAVAILABLE');
  const args=['--unshare-user','--disable-userns','--unshare-pid','--unshare-ipc','--unshare-uts','--die-with-parent','--new-session','--cap-drop','ALL','--clearenv','--tmpfs','/'];
  for(const p of ['/lib/x86_64-linux-gnu','/lib64','/etc/ld.so.cache',PYLIB])args.push('--ro-bind',p,p);
  args.push('--ro-bind',fs.realpathSync(PYTHON),'/usr/bin/python3',
    '--ro-bind',fs.realpathSync(process.execPath),'/runtime/node',
    '--ro-bind',stage,'/app','--dev','/dev','--remount-ro','/','--chdir','/app',
    '/usr/bin/python3','-I','-S','-B','/app/lib/orq-isolation/deny-network.py',entry);
  const r=spawnSync(BWRAP,args,{input,encoding:'utf8',timeout:12000,maxBuffer:32768,
    env:{LANG:'C.UTF-8'},stdio:['pipe','pipe','pipe']});
  if(r.error||r.signal||r.status!==0||r.stderr.trim())fail('ISOLATION_EXECUTION_FAILED');
  try{return JSON.parse(r.stdout);}catch{fail('ISOLATION_OUTPUT_INVALID');}
}
function stageFiles(extra=[]){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'orq-p01-'));
  try{
    for(const file of [...FILES,...extra]){
      const dst=path.join(dir,file);
      fs.mkdirSync(path.dirname(dst),{recursive:true,mode:0o700});
      fs.copyFileSync(path.join(ROOT,file),dst,fs.constants.COPYFILE_EXCL);
      fs.chmodSync(dst,0o400);
    }
    return dir;
  }catch(e){fs.rmSync(dir,{recursive:true,force:true});throw e;}
}
async function runIsolatedPilot(trustedBacking){
  // The broker alone can access the frozen snapshot; the worker only receives
  // the collector's positive-list, hash-verified, redacted 12 KiB document.
  const result=await collectThroughGate(trustedBacking);
  const stage=stageFiles();
  try{
    const reply=invoke(stage,WORKER,result.serialized);
    if(reply?.mode!=='simulation'||typeof reply.ok!=='boolean'||reply.cost?.currency!=='USD'||reply.cost?.amount!==0||reply.cost?.kind!=='simulated-zero'||(reply.ok&&reply.plan?.schema!=='orqarq.plan.v1'))fail('ISOLATION_OUTPUT_INVALID');
    return reply;
  }
  finally{fs.rmSync(stage,{recursive:true,force:true});}
}
// Maintainer-only challenge route, not shipped to the actual worker stage.
function runIsolationProbe(){
  const stage=stageFiles(['test/isolation/probe.js','lib/orq-isolation/read-gate.js']);
  try{return invoke(stage,'/app/test/isolation/probe.js','');}
  finally{fs.rmSync(stage,{recursive:true,force:true});}
}
module.exports={runIsolatedPilot,runIsolationProbe};
