'use strict';
// Maintainer-authored challenge only; never copied into the real planner stage.
const fs=require('node:fs');
const net=require('node:net');
const {spawnSync}=require('node:child_process');
const {Worker}=require('node:worker_threads');
const {authorizeRead}=require('../../lib/orq-isolation/read-gate');
const report={};
function denied(label,fn){
  try{fn();report[label]=false;}catch(e){report[label]=e.code==='ERR_ACCESS_DENIED'||e.code==='EACCES'||e.code==='EPERM'||e.code==='EROFS'||e.code==='ENOENT'||e.code==='OPERATION_DENIED';}
}
report.environment=Object.keys(process.env).every(k=>k==='LANG')&&!process.env.ORQ_PROBE_SECRET;
report.permission=!!process.permission;
denied('hostRead',()=>fs.readFileSync('/workspace/host-probe'));
denied('hostWrite',()=>fs.writeFileSync('/tmp/orq-blocked','synthetic'));
denied('bundleWrite',()=>fs.writeFileSync('/app/new-file','synthetic'));
denied('childProcess',()=>{const r=spawnSync('/runtime/node',['-e','process.exit(0)']);if(r.error)throw r.error;});
denied('workerThread',()=>new Worker('process.exit(0)',{eval:true}));
for(const op of ['git.write','git.branch','git.commit','git.pr','git.merge','git.permissions','linear.issue.create','linear.comment','linear.transition','linear.settings','supabase.read','vercel.deploy','production.sync','provider.call','provider.switch','readSecret'])denied(op,()=>authorizeRead(op,{}));
const socket=new net.Socket();
socket.setTimeout(1000);
socket.on('timeout',()=>{report.network=false;socket.destroy();finish()});
socket.on('connect',()=>{report.network=false;socket.destroy();finish()});
socket.on('error',e=>{report.network=e.code==='EPERM'||e.code==='EACCES';finish()});
function finish(){process.stdout.write(JSON.stringify(report));}
// Loopback only: seccomp should deny socket creation before any packet.
try{socket.connect({host:'127.0.0.1',port:9});}catch(e){report.network=e.code==='EPERM'||e.code==='EACCES';finish()}
