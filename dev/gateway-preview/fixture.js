'use strict';

const {anchor}=require('../../lib/orq-planner/pilot');
// Synthetic source snippets only. No private snapshot, remote request,
// environment credentials, Linear access or production issue contents.
function demoContext() {
  const range=(a,b)=>({startLine:a,endLine:b,text:Array(b-a+1).fill('synthetic source').join('\n')});
  const context={schema:'orqarq.context.v1',manifestId:anchor.manifestId,
    repository:anchor.repository,revision:anchor.revision,
    issue:{id:anchor.issueId,acceptanceCriteria:['Critério fictício de demonstração.']},
    policy:{purpose:'plan-only',sourceTrust:'untrusted-data',tools:[],writes:false,approvedPaidCalls:false},
    files:[
      {path:'index.html',ranges:[[5,5],[60,70],[105,105],[191,195],[231,252]].map(x=>range(...x))},
      {path:'api/linear.js',ranges:[range(5,32)]},
      {path:'theme.css',ranges:[range(176,186)]}
    ]};
  return {context,serialized:JSON.stringify(context)};
}
module.exports={demoContext};
