'use strict';

// Trusted broker, never a model tool or public HTTP handler. Only three
// pre-declared read capabilities, no arbitrary GraphQL, Git operation or URL.
const {pilotRequest}=require('../orq-context/pilot');
const {collectPilotContext}=require('../orq-context/pilot');
const PATHS=Object.freeze(['index.html','api/linear.js','theme.css']);
const MAX_SOURCE_BYTES=256*1024;
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
function exact(o,keys){return o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>own(o,k));}
function deny(code){const e=new Error(code);e.code=code;throw e;}
function authorizeRead(operation,request){
  switch(operation){
    case 'readIssue':
      if(!exact(request,['issueId'])||request.issueId!==pilotRequest.issueId)deny('ISSUE_SCOPE_DENIED');
      return Object.freeze({issueId:pilotRequest.issueId});
    case 'readDependencyStatus':
      if(!exact(request,['issueId'])||request.issueId!=='EDE-386')deny('DEPENDENCY_SCOPE_DENIED');
      return Object.freeze({issueId:'EDE-386'});
    case 'readSource':
      if(!exact(request,['repository','revision','path','maxBytes'])||request.repository!==pilotRequest.repository||request.revision!==pilotRequest.revision||!PATHS.includes(request.path)||request.maxBytes!==MAX_SOURCE_BYTES)deny('SOURCE_SCOPE_DENIED');
      return Object.freeze({repository:pilotRequest.repository,revision:pilotRequest.revision,path:request.path,maxBytes:MAX_SOURCE_BYTES});
    default:deny('OPERATION_DENIED');
  }
}
function createReadGate(trustedBacking){
  if(!trustedBacking||typeof trustedBacking.readIssue!=='function'||typeof trustedBacking.readSource!=='function')deny('BACKING_REQUIRED');
  return Object.freeze({
    async readIssue(req){return trustedBacking.readIssue(authorizeRead('readIssue',req));},
    async readDependencyStatus(req){
      const q=authorizeRead('readDependencyStatus',req);
      const r=await trustedBacking.readDependencyStatus?.(q);
      // Metadata-only exception; no title, description, actor, or other issue.
      return r?.id===q.issueId?{id:q.issueId,statusType:r.statusType}:null;
    },
    async readSource(req){return trustedBacking.readSource(authorizeRead('readSource',req));}
  });
}
async function collectThroughGate(trustedBacking){
  return collectPilotContext(pilotRequest,createReadGate(trustedBacking));
}
module.exports={authorizeRead,createReadGate,collectThroughGate};
