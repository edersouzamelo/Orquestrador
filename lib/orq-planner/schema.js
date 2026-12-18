'use strict';

// Portable JSON Schema for a future provider adapter. Provider-specific schema
// compatibility must be tested after selection; local JS validation is mandatory.
const str=maxLength=>({type:'string',minLength:1,maxLength});
const list=(items,minItems,maxItems)=>({type:'array',items,minItems,maxItems});
const object=properties=>({type:'object',additionalProperties:false,
  properties,required:Object.keys(properties)});
function planSchema(paths) {
  const evidence=object({
    path:{type:'string',enum:[...paths]},
    startLine:{type:'integer',minimum:1},
    endLine:{type:'integer',minimum:1}
  });
  const grounded=object({text:str(700),evidence:list(evidence,1,5)});
  return object({
    schema:{type:'string',enum:['orqarq.plan.v1']},
    objective:str(400),
    currentBehavior:list(grounded,1,8),
    changes:list(grounded,1,8),
    states:list(object({
      id:{type:'string',enum:['fresh','stale','error','syncing','unconfigured','unknown']},
      label:str(70),behavior:str(650)
    }),3,8),
    accessibility:str(850),
    tests:list(object({scenario:str(350),expected:str(350)}),1,12),
    rollback:str(850),
    risks:list(str(350),0,8),
    unknowns:list(str(350),0,8)
  });
}
module.exports={planSchema};
