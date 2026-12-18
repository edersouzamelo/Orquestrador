'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createPreviewService}=require('../dev/gateway-preview/server');

// Minimal DOM harness for interaction wiring against the actual preview
// service. It intentionally does NOT emulate CSS/layout or claim browser
// compatibility. The separate browser-check runs in real Chromium.
class Element {
  constructor(tag='div'){
    this.tagName=tag;this.children=[];this.dataset={};this.attributes={};this.events={};
    this.hidden=false;this.disabled=false;this.checked=false;this.className='';this._text='';this._value='';
    this.classList={toggle:(k,on)=>{const classes=new Set(this.className.split(' ').filter(Boolean));on?classes.add(k):classes.delete(k);this.className=[...classes].join(' ');}};
  }
  set textContent(v){this._text=String(v);this.children=[];}
  get textContent(){return this._text+this.children.map(x=>x.textContent).join('');}
  append(...items){this.children.push(...items);}
  replaceChildren(...items){this.children=items;this._text='';if(this.tagName==='select')this.selectedIndex=0;}
  get options(){return this.children.flatMap(x=>x.tagName==='optgroup'?x.children:x.tagName==='option'?[x]:[]);}
  set selectedIndex(i){this._value=this.options[i]?.value??'';}
  get selectedIndex(){return this.options.findIndex(o=>o.value===this._value);}
  set value(v){this._value=String(v);if(this.tagName==='select'&&!this.options.some(o=>o.value===this._value))this._value='';}
  get value(){return this._value;}
  setAttribute(k,v){this.attributes[k]=String(v);}
  addEventListener(k,fn){(this.events[k]??=[]).push(fn);}
  async emit(k){if(this.disabled)return;await Promise.all((this.events[k]??[]).map(fn=>fn({target:this})));}
  querySelectorAll(k){if(k==='input')return this.children.filter(x=>x.tagName==='input');return [];}
}
class Root extends Element{
  set innerHTML(markup){
    this.refs={};
    for(const match of markup.matchAll(/<([a-z0-9]+)[^>]*data-oqg="([^"]+)"[^>]*>/g)){
      const el=new Element(match[1]);el.dataset.oqg=match[2];this.refs[match[2]]=el;
    }
    for(const v of ['auto','manual']){
      assert(markup.includes('value="'+v+'"'));
      const radio=new Element('input');radio.value=v;this.refs.modeFields.append(radio);
    }
    for(const v of ['normal','credit','rate','uncertain']){
      assert(markup.includes('value="'+v+'"'));
      const opt=new Element('option');opt.value=v;this.refs.scenario.append(opt);
    }
    this.refs.scenario.selectedIndex=0;
  }
  querySelectorAll(k){return k==='[data-oqg]'?Object.values(this.refs):[];}
  querySelector(k){return this.refs[k.match(/"([^"]+)"/)?.[1]];}
}
const tick=()=>new Promise(r=>setImmediate(r));
test('selector event wiring exercises actual gateway service and disables unsafe actions',async()=>{
  const previous=global.document;
  global.document={createElement:tag=>new Element(tag)};
  const root=new Root(),service=createPreviewService();
  let dispose,failNext=false;
  try{
    const {mountGatewaySelector}=await import('../ui/orq-gateway/selector.js');
    dispose=mountGatewaySelector(root,{load:async()=>service.view(),send:async data=>{
      const result=await service.action(data);
      if(failNext){failNext=false;throw Error('lost response');}
      return {result,state:service.view()};
    }});
    const r=root.refs,click=k=>r[k].emit('click');
    await tick();
    assert.equal(r.status.textContent,'SEM SELEÇÃO');assert(r.run.disabled);
    assert(r.total.textContent.includes('20,00'));assert.equal(r.model.options.length,4);
    await click('apply');assert.equal(r.status.textContent,'AGUARDANDO');assert(r.run.disabled);
    assert.equal(r.to.textContent,'Claude Haiku 5.5');assert.equal(r.callsA.textContent,'0');
    await click('approve');assert.equal(r.status.textContent,'PRONTO');assert(!r.run.disabled);
    await click('run');assert.equal(r.callsA.textContent,'1');assert.equal(r.callsO.textContent,'0');
    assert.match(r.feedback.textContent,/Plano simulado validado/);
    r.scenario.value='credit';await click('run');assert.equal(r.to.textContent,'GPT-6 Luna');
    assert.equal(r.status.textContent,'AGUARDANDO');assert(r.run.disabled);assert.equal(r.callsO.textContent,'0');
    await click('deny');assert.equal(r.status.textContent,'PAUSADO');assert(r.run.disabled);
    const manual=r.modeFields.children[1];manual.checked=true;await manual.emit('change');
    assert.equal(r.modelWrap.hidden,false);r.model.value='gpt-6.2-sol';await r.model.emit('change');
    await click('apply');assert.equal(r.to.textContent,'GPT-6.2 Sol');await click('approve');
    assert.equal(r.active.textContent,'GPT-6.2 Sol');r.scenario.value='normal';await click('run');
    assert.equal(r.callsO.textContent,'1');
    // A lost response must never trigger automatic repetition of a call.
    failNext=true;await click('run');assert.equal(r.status.textContent,'DESCONECTADO');assert(r.run.disabled);
    assert.equal(service.view().transportCalls.openai,2);
    await click('refresh');assert.equal(r.callsO.textContent,'2');assert(!r.run.disabled);
    // Two expensive-model calls leave insufficient headroom for a third.
    r.scenario.value='uncertain';await click('run');assert.equal(r.status.textContent,'PAUSADO');
    assert.equal(r.callsO.textContent,'2');assert.match(r.feedback.textContent,/Nenhum modelo elegível/);
    r.model.value='gpt-6-luna';await r.model.emit('change');await click('apply');
    assert.equal(r.to.textContent,'GPT-6 Luna');await click('approve');
    await click('run');assert.equal(r.status.textContent,'BLOQUEADO');
    assert(r.run.disabled);assert(r.apply.disabled);assert(r.deplete.disabled);
    await click('reset');assert.equal(r.status.textContent,'SEM SELEÇÃO');assert.equal(r.callsO.textContent,'0');
    assert.equal(r.modelWrap.hidden,true);assert(r.run.disabled);
  }finally{dispose?.();global.document=previous;}
});
