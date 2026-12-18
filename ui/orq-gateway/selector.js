// Reusable UI for the ORQ-P01 persisted simulation gateway. The host supplies its
// transport. This component never talks to Anthropic, OpenAI or Linear.
const providers={anthropic:'Claude · Anthropic',openai:'GPT · OpenAI'};
const names={'claude-haiku-5-5':'Claude Haiku 5.5','claude-sonnet-5-5':'Claude Sonnet 5.5',
  'gpt-6-luna':'GPT-6 Luna','gpt-6.2-sol':'GPT-6.2 Sol'};
const messages={
  READY:'Seleção autorizada. O ensaio pode ser executado.',
  AWAITING_APPROVAL:'Mudança proposta. Nenhuma chamada será feita ao novo modelo antes da confirmação.',
  PAUSED:'Fila pausada. Solicite uma nova seleção para retomar.',
  NO_ELIGIBLE_MODEL:'Nenhum modelo elegível para esta seleção. Confira o saldo e o limite simulado.',
  INVALID_SELECTION:'Modelo ou modo de seleção inválido.',
  INVALID_APPROVAL:'A autorização não corresponde à proposta atual.',
  APPROVAL_EXPIRED:'A proposta expirou. Solicite uma nova seleção.',
  PROPOSAL_STALE:'O saldo ou a elegibilidade mudou. Solicite uma nova proposta.',
  INSUFFICIENT_BALANCE:'O provedor simulado informou falta de saldo. A fila aguarda sua decisão.',
  RATE_LIMITED:'Limite de frequência simulado. A fila foi pausada sem troca automática.',
  BILLING_UNCERTAIN:'Cobrança simulada incerta. A reserva foi retida; os dois provedores estão bloqueados.',
  RECONCILIATION_REQUIRED:'Reconciliação requerida. Reiniciar cria outro ensaio fictício; o registro anterior permanece no histórico.',
  DUPLICATE_REQUEST:'Esta tentativa já foi registrada. Não foi repetida.',
  STALE_SESSION:'O ensaio foi reiniciado em outra aba. Atualize o estado.',
  STALE_SNAPSHOT:'A observação do saldo é antiga. Atualize e tente novamente.',
  CANCELLED:'Ensaio cancelado.',TIMEOUT:'Tempo limite. A fila está bloqueada para reconciliação.',
  BUSY:'Aguarde o ensaio em andamento.',RESET:'Novo ensaio iniciado. O histórico anterior permanece registrado; nenhum saldo real foi modificado.',
  OK:'Resultado fictício contabilizado. Custo real de API: US$ 0,00.',
  INVALID_CONTEXT:'Contexto rejeitado antes da chamada.',
  INVALID_REQUEST:'Solicitação recusada.',PROVIDER_UNAVAILABLE:'Provedor indisponível. Nenhuma troca automática.'
};
const auditNames={'approval-requested':'Proposta criada','approval-granted':'Seleção autorizada',
  'approval-denied':'Troca recusada','approval-expired':'Proposta vencida','approval-stale':'Proposta desatualizada',
  'selection-unchanged':'Seleção mantida','no-eligible-model':'Sem modelo elegível',
  reserved:'Reserva criada',settled:'Reserva conciliada','reservation-held':'Reserva retida',
  'wallet-refreshed':'Saldo simulado atualizado',reset:'Novo ensaio iniciado'};
const walletState={estimated:'Estimativa fictícia',blocked:'Bloqueado',expired:'Expirado',stale:'Desatualizado',
  'unknown-expiration':'Validade desconhecida'};
const reasons={'initial-selection':'Primeira seleção do ensaio','selection-change':'Alteração solicitada pelo operador',
  'balance-or-eligibility-change':'Saldo ou elegibilidade mudou',
  'provider-reported-insufficient-balance':'Crédito insuficiente informado pelo provedor'};
const money=(micros,digits=2)=>'US$ '+(micros/1e6).toLocaleString('pt-BR',{minimumFractionDigits:digits,maximumFractionDigits:digits});
const time=t=>new Date(t).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
const modelLabel=m=>m?names[m.model]??m.model:'Nenhum modelo autorizado';
const providerLabel=p=>providers[p]??p;
const glyph=p=>p==='anthropic'?'✳':p==='openai'?'◎':'';
const providerForModel=m=>m?.provider??(m?.model?.startsWith('claude-')?'anthropic':m?.model?.startsWith('gpt-')?'openai':null);
const markedModel=m=>m?[(glyph(providerForModel(m))),modelLabel(m)].filter(Boolean).join(' '):modelLabel(m);
const text=(el,value)=>{el.textContent=value;};
const node=(tag,content,cls)=>{const el=document.createElement(tag);if(content!==undefined)text(el,content);if(cls)el.className=cls;return el;};
function providerIcon(p){
  const el=node('span',glyph(p),'oqg-provider-icon '+(p==='anthropic'?'oqg-claude':'oqg-gpt'));
  el.setAttribute('aria-hidden','true');return el;
}
function modelNode(el,m){
  const p=providerForModel(m);
  if(!p){text(el,modelLabel(m));return;}
  el.replaceChildren(providerIcon(p),node('span',modelLabel(m)));
}
function providerNode(p){
  const el=node('span',undefined,'oqg-provider-label');
  el.append(providerIcon(p),node('span',providerLabel(p)));return el;
}
const template=`
<div class="oqg">
  <div class="oqg-heading">
    <div><h2>Motor de inteligência</h2><p>Escolha automática por saldo ou seleção manual de modelo.</p></div>
    <span class="oqg-chip oqg-safe">SIMULAÇÃO · US$ 0,00 REAL</span>
  </div>
  <div class="oqg-card oqg-overview">
    <div class="oqg-overview-title">
      <div><span class="oqg-label">Saldo fictício disponível</span><div class="oqg-total" data-oqg="total">...</div></div>
      <div class="oqg-budget"><span class="oqg-label">Teto do ensaio</span><b data-oqg="budget">...</b><small data-oqg="spent">...</small></div>
    </div>
    <div class="oqg-wallets" data-oqg="wallets"></div>
    <p class="oqg-note">Ensaio persistente no Supabase. Saldos fictícios, sem chamadas pagas; modelo, reservas e histórico são preservados ao recarregar.</p>
  </div>
  <div class="oqg-columns">
    <div class="oqg-card oqg-selection">
      <div class="oqg-card-title"><h3>Seleção de IA</h3><span class="oqg-chip" data-oqg="status">CARREGANDO</span></div>
      <div class="oqg-current"><span class="oqg-label">Modelo autorizado</span><b data-oqg="active">...</b><small data-oqg="provider"></small></div>
      <fieldset class="oqg-modes" data-oqg="modeFields">
        <legend>Modo de seleção</legend>
        <label><input type="radio" name="oqg-mode" value="auto" checked><span>Automático<small>Maior saldo elegível</small></span></label>
        <label><input type="radio" name="oqg-mode" value="manual"><span>Manual<small>Escolher o modelo</small></span></label>
      </fieldset>
      <label class="oqg-model" data-oqg="modelWrap" hidden>Modelo e provedor
        <select data-oqg="model" aria-label="Modelo e provedor"></select>
      </label>
      <button type="button" class="oqg-btn oqg-primary" data-oqg="apply">Solicitar seleção</button>
      <div class="oqg-approval" data-oqg="approval" hidden>
        <div class="oqg-card-title"><h4>Autorizar seleção</h4><span class="oqg-chip oqg-warn">AGUARDANDO</span></div>
        <p data-oqg="reason"></p>
        <div class="oqg-route"><div><span class="oqg-label">De</span><b data-oqg="from"></b></div><span class="oqg-arrow" aria-hidden="true">→</span><div><span class="oqg-label">Para</span><b data-oqg="to"></b></div></div>
        <dl class="oqg-facts"><div><dt>Saldo disponível</dt><dd data-oqg="proposalBalance"></dd></div><div><dt>Reserva máxima fictícia</dt><dd data-oqg="proposalReserve"></dd></div><div><dt>Válida até</dt><dd data-oqg="expiry"></dd></div></dl>
        <div class="oqg-actions"><button type="button" class="oqg-btn" data-oqg="deny">Recusar e pausar</button><button type="button" class="oqg-btn oqg-primary" data-oqg="approve">Autorizar seleção</button></div>
      </div>
      <p class="oqg-note" data-oqg="selectionHint">A primeira seleção e toda mudança de modelo exigem confirmação.</p>
    </div>
    <div class="oqg-card oqg-execution">
      <div class="oqg-card-title"><h3>Ensaio de execução</h3><span class="oqg-chip">OFFLINE</span></div>
      <p>Registra um cenário fictício no livro de ensaio, sem enviar dados a nenhum provedor de IA.</p>
      <label class="oqg-model">Cenário de resposta
        <select data-oqg="scenario" aria-label="Cenário de resposta">
          <option value="normal">Resposta válida</option>
          <option value="credit">Crédito insuficiente</option>
          <option value="rate">Limite de frequência</option>
          <option value="uncertain">Cobrança incerta</option>
        </select>
      </label>
      <button type="button" data-oqg="run" class="oqg-btn oqg-primary" disabled>Executar ensaio</button>
      <div class="oqg-stats"><div><span class="oqg-label oqg-provider-label"><span class="oqg-provider-icon oqg-claude" aria-hidden="true">✳</span>Chamadas Claude</span><b data-oqg="callsA">0</b></div><div><span class="oqg-label oqg-provider-label"><span class="oqg-provider-icon oqg-gpt" aria-hidden="true">◎</span>Chamadas GPT</span><b data-oqg="callsO">0</b></div><div><span class="oqg-label">Reserva retida</span><b data-oqg="held">US$ 0,000000</b></div></div>
      <div class="oqg-feedback" role="status" aria-live="polite" data-oqg="feedback">Carregando simulação...</div>
      <div class="oqg-actions oqg-tools"><button type="button" data-oqg="deplete" class="oqg-btn">Esgotar saldo ativo</button><button type="button" data-oqg="refresh" class="oqg-btn">Atualizar estado</button><button type="button" data-oqg="reset" class="oqg-btn">Novo ensaio fictício</button></div>
    </div>
  </div>
  <div class="oqg-card oqg-history">
    <div class="oqg-card-title"><h3>Histórico do gateway</h3><span class="oqg-label">ÚLTIMOS EVENTOS DO ENSAIO</span></div>
    <ol data-oqg="audit" class="oqg-audit"></ol>
  </div>
</div>`;

export function mountGatewaySelector(root,{load,send}) {
  if(!root||typeof load!=='function'||typeof send!=='function')throw Error('INVALID_GATEWAY_HOST');
  root.innerHTML=template; // constant markup only; all server values use textContent
  const ref=key=>root.querySelector('[data-oqg="'+key+'"]');
  const refs=Object.fromEntries([...root.querySelectorAll('[data-oqg]')].map(e=>[e.dataset.oqg,e]));
  let state=null,busy=false,disconnected=false,draftMode='auto',draftModel='',message='',lastProposal=null;
  const radios=[...refs.modeFields.querySelectorAll('input')];
  const controls=['apply','approve','deny','run','deplete','refresh','reset','model','scenario'];
  function walletCards() {
    const list=[];
    for(const p of ['anthropic','openai']) {
      const w=state.wallets[p];
      const card=node('div',undefined,'oqg-wallet'+(p===state.active?.provider?' oqg-wallet-active':''));
      const header=node('div',undefined,'oqg-wallet-top');
      header.append(providerNode(p),node('span',walletState[w.state]??w.state,'oqg-wallet-state'));
      const amount=node('b',money(w.availableMicros),'oqg-wallet-amount');
      const meta=node('small','Observado às '+time(w.observedAt)+' · '+(w.expiresAt?'Validade '+new Date(w.expiresAt).toLocaleDateString('pt-BR'):'Sem validade confirmada'));
      const usage=node('small','Uso '+money(w.spentMicros,6)+' · Reserva '+money(w.heldMicros,6));
      const meter=node('progress');meter.max=Math.max(1,w.balanceMicros);meter.value=w.availableMicros;
      meter.setAttribute('aria-label','Saldo fictício disponível de '+providerLabel(p));
      card.append(header,amount,meter,meta,usage);list.push(card);
    }
    refs.wallets.replaceChildren(...list);
  }
  function catalog() {
    const prior=draftModel||state.policy?.model||state.active?.model||state.models[0]?.model;
    refs.model.replaceChildren(...['anthropic','openai'].map(p=>{
      const group=document.createElement('optgroup');group.label=glyph(p)+' '+providerLabel(p);
      for(const m of state.models.filter(m=>m.provider===p)){
        const o=node('option',markedModel(m)+' · reserva '+money(m.maxCostMicros,6));o.value=m.model;group.append(o);
      }
      return group;
    }));
    refs.model.value=prior;
    if(!refs.model.value)refs.model.selectedIndex=0;
    draftModel=refs.model.value;
  }
  function audit() {
    const entries=state.audit.slice(-8).reverse().map(e=>{
      const li=node('li'),bits=node('div'),timeEl=node('time',time(e.at));timeEl.dateTime=new Date(e.at).toISOString();
      const heading=node('b',auditNames[e.event]??e.event);
      const destination=e.to??(e.model?{model:e.model}:null);
      const detail=[destination?markedModel(destination):e.provider?glyph(e.provider)+' '+providerLabel(e.provider):'',
        typeof e.simulatedMicros==='number'?money(e.simulatedMicros,6):
          typeof e.reserveMicros==='number'?money(e.reserveMicros,6):'',e.code?messages[e.code]??e.code:''].filter(Boolean).join(' · ');
      bits.append(heading);if(detail)bits.append(node('small',detail));
      li.append(timeEl,bits);return li;
    });
    if(!entries.length)entries.push(node('li','Nenhum evento registrado.','oqg-empty'));
    refs.audit.replaceChildren(...entries);
  }
  function buttons() {
    const unavailable=busy||disconnected||!state;
    const locked=unavailable||state?.inFlight||state?.uncertain;
    controls.forEach(k=>refs[k].disabled=unavailable);
    refs.refresh.disabled=busy;
    refs.reset.disabled=unavailable||state?.inFlight;
    for(const k of ['apply','model','scenario'])refs[k].disabled=locked;
    radios.forEach(r=>r.disabled=locked);
    refs.approve.disabled=locked||!state?.pending||Date.now()>=state.pending.expiresAt;
    refs.deny.disabled=locked||!state?.pending;
    refs.run.disabled=locked||!state?.active||!!state?.pending||state?.paused;
    refs.deplete.disabled=locked||!state?.active||!!state?.pending||state?.paused;
    refs.modelWrap.hidden=draftMode!=='manual';
    refs.modeFields.setAttribute('aria-busy',String(busy));
  }
  function render() {
    if(!state){text(refs.feedback,message||'Carregando simulação...');buttons();return;}
    text(refs.total,money(Object.values(state.wallets).reduce((n,w)=>n+w.availableMicros,0)));
    text(refs.budget,money(state.budget.limitMicros));
    text(refs.spent,'Consumido '+money(state.budget.spentMicros,6));
    walletCards();catalog();
    radios.forEach(r=>r.checked=r.value===draftMode);
    const status=disconnected?'DESCONECTADO':state.uncertain?'BLOQUEADO':state.pending?'AGUARDANDO':state.inFlight?'EXECUTANDO':state.paused?'PAUSADO':state.active?'PRONTO':'SEM SELEÇÃO';
    text(refs.status,status);
    refs.status.className='oqg-chip '+(status==='PRONTO'?'oqg-safe':status==='BLOQUEADO'?'oqg-error':status==='AGUARDANDO'?'oqg-warn':'');
    modelNode(refs.active,state.active);
    text(refs.provider,state.active?providerLabel(state.active.provider)+' · '+(state.policy?.mode==='manual'?'Modo manual':'Modo automático'):'Selecione um modo para começar.');
    const proposal=state.pending;refs.approval.hidden=!proposal;
    if(proposal){
      text(refs.reason,reasons[proposal.reason]??'Mudança de seleção');
      modelNode(refs.from,proposal.from);modelNode(refs.to,proposal.to);
      text(refs.proposalBalance,money(proposal.availableMicros,6));
      text(refs.proposalReserve,money(proposal.maxCostMicros,6));
      text(refs.expiry,time(proposal.expiresAt));
      text(refs.approve,proposal.from?'Autorizar troca':'Autorizar seleção');
      if(lastProposal!==proposal.id)refs.approval.dataset.proposal=proposal.id;
    }
    lastProposal=proposal?.id??null;
    text(refs.callsA,String(state.transportCalls?.anthropic??0));
    text(refs.callsO,String(state.transportCalls?.openai??0));
    text(refs.held,money(state.budget.heldMicros,6));
    text(refs.feedback,message||'Selecione o provedor e autorize a primeira execução.');
    refs.feedback.classList.toggle('oqg-error-text',!!state.uncertain||disconnected);
    audit();buttons();
  }
  function setState(next,resetDraft=false) {
    if(!next||next.mode!=='simulation'||!Number.isSafeInteger(next.session))throw Error('INVALID_STATE');
    if(resetDraft||state?.session!==next.session){
      draftMode=next.policy?.mode??'auto';draftModel=next.policy?.model??next.active?.model??'';
    }
    state=next;
  }
  async function refresh() {
    if(busy)return;busy=true;buttons();
    try{setState(await load());disconnected=false;message='Estado do ensaio atualizado.';}
    catch{disconnected=true;message='Prévia indisponível. Nenhuma ação será repetida automaticamente. Atualize o estado.';}
    finally{busy=false;render();}
  }
  async function act(action,extra={}) {
    if(busy||disconnected||!state)return;
    busy=true;buttons();
    try{
      const data=await send({session:state.session,action,...extra});
      setState(data.state,action==='reset');
      const r=data.result;
      message=messages[r.code]??'Ensaio interrompido: '+r.code;
      if(action==='decide'&&r.ok){draftMode=state.policy?.mode??'auto';draftModel=state.policy?.model??state.active?.model??draftModel;}
      if(r.ok&&r.provider&&r.model)message+=' '+markedModel(r)+'.';
      if(r.suggestion?.model)message+=' Alternativa: '+markedModel(r.suggestion)+'.';
      if(r.code==='STALE_SESSION')disconnected=true;
    }catch{
      // A response may have been lost after an action. Never repeat it.
      disconnected=true;message='Resposta não confirmada. Atualize o estado antes de qualquer nova ação.';
    }finally{busy=false;render();}
  }
  radios.forEach(r=>r.addEventListener('change',()=>{draftMode=r.value;buttons();}));
  refs.model.addEventListener('change',()=>{draftModel=refs.model.value;});
  refs.apply.addEventListener('click',()=>act('select',{choice:draftMode==='manual'?{mode:'manual',model:draftModel}:{mode:'auto'}}));
  refs.approve.addEventListener('click',()=>{if(state?.pending)act('decide',{proposalId:state.pending.id,decision:'approve'});});
  refs.deny.addEventListener('click',()=>{if(state?.pending)act('decide',{proposalId:state.pending.id,decision:'deny'});});
  refs.run.addEventListener('click',()=>act('run',{requestId:crypto.randomUUID(),scenario:refs.scenario.value}));
  refs.deplete.addEventListener('click',()=>act('deplete'));
  refs.refresh.addEventListener('click',refresh);
  refs.reset.addEventListener('click',()=>act('reset'));
  const tick=setInterval(()=>{if(state?.pending)buttons();},1000);
  refresh();
  return ()=>{clearInterval(tick);root.replaceChildren();};
}
