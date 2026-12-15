
const base='https://jhxdlzecuqxpkiodowdf.supabase.co';
const apikey='sb_publishable_-LQkeKJ2ddS4UzybBc6Mwg__PHw4sqg';

module.exports=async(req,res)=>{
 res.setHeader('Cache-Control','private, no-store');
 if(req.method!=='POST')return res.status(405).end();
 const Authorization=req.headers.authorization;
 if(!/^Bearer [\w.-]+$/.test(Authorization||''))return res.status(401).end();
 let etapa='auth';const report=etapa=>rpc('orq_status',{etapa}).catch(()=>{});async function rpc(name,body={}){
 const r=await fetch(base+'/rest/v1/rpc/'+name,{method:'POST',headers:{apikey,Authorization,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(8000)});
 if(!r.ok){const err=await r.json().catch(()=>({}));etapa+=' '+r.status+' '+String(err.code||'').slice(0,10)+' '+(['conflict','invalid','invalid issue'].includes(err.message)?err.message:'');console.warn('RPC',name,r.status);throw Error();}
 return r.json()
 }
 try{
 if(await rpc('orquestrador_autorizado')!==true)return res.status(403).end();
 if(!process.env.LINEAR_API_KEY)return res.status(503).json({configured:false});
 etapa='fila';await report(etapa);const {at}=await rpc('orquestrador_fila');
 const items=[];let after=null;
 do{etapa='linear '+items.length;
 const r=await fetch('https://api.linear.app/graphql',{method:'POST',headers:{Authorization:process.env.LINEAR_API_KEY,'Content-Type':'application/json'},signal:AbortSignal.timeout(10000),body:JSON.stringify({query:`query Queue($after:String){issues(first:40,after:$after,filter:{team:{id:{eq:"45b0de6b-5609-491e-bb5d-1f57935be573"}}}){nodes{identifier title dueDate priority project{name} state{name type} labels(first:10){nodes{name} pageInfo{hasNextPage}} inverseRelations(first:8){nodes{type issue{identifier state{type}}} pageInfo{hasNextPage}}} pageInfo{hasNextPage endCursor}}}`,variables:{after}})});
 etapa+=' HTTP '+r.status; const j=await r.json();if(j.errors?.length)etapa+=' '+String(j.errors[0]?.extensions?.code||'graphql').replace(/[^A-Z_]/gi,'').slice(0,30);if(!r.ok||j.errors?.length){console.warn('Linear query',r.status,String(j.errors?.[0]?.extensions?.code||'unknown').slice(0,40));throw Error();}
 const {nodes,pageInfo}=j.data.issues;
 for(const t of nodes)if(['started','unstarted','backlog','triage'].includes(t.state.type))items.push({id:t.identifier,title:t.title,dueDate:t.dueDate,priority:t.priority,status:t.state.name,project:t.project?.name||null,labels:t.labels.nodes.map(l=>l.name),partial:t.labels.pageInfo.hasNextPage||t.inverseRelations.pageInfo.hasNextPage,blockers:t.inverseRelations.nodes.filter(r=>r.type==="blocks"&&r.issue?.state?.type!=="completed").map(r=>r.issue?.identifier||"Dependência")});
 if(pageInfo.hasNextPage&&(!pageInfo.endCursor||pageInfo.endCursor===after))throw Error();
 after=pageInfo.hasNextPage?pageInfo.endCursor:null;
 }while(after);
 etapa='validar '+items.length;if(!items.length||new Set(items.map(t=>t.id)).size!==items.length)throw Error();
 etapa='importar '+items.length+' '+items.filter(t=>!/^EDE-[0-9]+$/.test(t.id)).length+' '+String(at).slice(0,27);await rpc('orq_importar',{itens:items,anterior:at});
 await report('ok '+items.length);return res.json({count:items.length});
 }catch(e){await report(etapa+' '+e.name);console.warn('Sync unavailable',e.name);return res.status(502).json({error:'sync'})}
};