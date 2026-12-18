'use strict';

// Optional development-only browser smoke test. Requires Playwright and a
// Chromium binary; neither is a runtime dependency of the gateway preview.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {listen}=require('./server');

async function main(){
  const server=await listen();
  const base='http://127.0.0.1:'+server.address().port;
  const external=[],errors=[];
  let browser;
  try{
    const executablePath=process.env.ORQ_CHROMIUM_PATH;
    browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{}),args:['--no-sandbox']});
    const page=await browser.newPage({viewport:{width:1440,height:1100}});
    await page.route('**/*',route=>{
      if(!route.request().url().startsWith(base+'/')){external.push(route.request().url());return route.abort();}
      return route.continue();
    });
    page.on('pageerror',e=>errors.push(e.message));
    const get=k=>page.locator('[data-oqg="'+k+'"]');
    const expectText=async(k,pattern)=>{await page.waitForFunction(([key,re])=>new RegExp(re).test(
      document.querySelector('[data-oqg="'+key+'"]').textContent),[k,pattern]);};
    const count=async(a,o)=>{assert.equal(await get('callsA').textContent(),String(a));assert.equal(await get('callsO').textContent(),String(o));};
    const shot=async name=>{if(process.env.ORQ_PREVIEW_SCREENSHOTS_DIR){await fs.mkdir(process.env.ORQ_PREVIEW_SCREENSHOTS_DIR,{recursive:true});await page.screenshot({path:path.join(process.env.ORQ_PREVIEW_SCREENSHOTS_DIR,name+'.png'),fullPage:true});}};
    const noOverflow=async()=>assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.goto(base);
    await expectText('status','SEM SELEÇÃO');assert(await get('run').isDisabled());await noOverflow();
    await get('apply').click();await expectText('status','AGUARDANDO');assert(await get('run').isDisabled());await count(0,0);
    await get('approve').click();await expectText('status','PRONTO');
    await get('run').click();await expectText('feedback','Plano simulado validado');await count(1,0);
    await get('scenario').selectOption('credit');
    await get('run').click();await expectText('status','AGUARDANDO');await expectText('to','GPT-6 Luna');
    assert(await get('run').isDisabled());await count(2,0);
    await shot('desktop-autorizacao');
    await get('deny').click();await expectText('status','PAUSADO');await count(2,0);assert(await get('run').isDisabled());
    await page.getByRole('radio',{name:/Manual/}).check();
    await get('model').selectOption('gpt-6.2-sol');await get('apply').click();await expectText('to','GPT-6.2 Sol');
    await get('approve').click();await expectText('active','GPT-6.2 Sol');
    await get('scenario').selectOption('normal');await get('run').click();await expectText('feedback','Plano simulado validado');await count(2,1);
    await get('scenario').selectOption('uncertain');await get('run').click();await expectText('status','BLOQUEADO');
    assert(await get('run').isDisabled());assert(await get('apply').isDisabled());assert(await get('deplete').isDisabled());
    await count(2,2);
    await get('reset').click();await expectText('status','SEM SELEÇÃO');await count(0,0);
    await page.setViewportSize({width:390,height:844});await noOverflow();
    await get('apply').click();await expectText('status','AGUARDANDO');await noOverflow();
    await get('approve').click();await expectText('status','PRONTO');
    await get('deplete').click();await expectText('to','GPT-6 Luna');await count(0,0);await noOverflow();
    await shot('mobile-autorizacao');
    await get('approve').click();await expectText('active','GPT-6 Luna');
    await get('run').click();await expectText('feedback','Plano simulado validado');await count(0,1);
    await page.setViewportSize({width:1440,height:1100});await shot('desktop-pronto');
    assert.deepEqual(external,[],'external requests');
    assert.deepEqual(errors,[],'browser errors');
    console.log('Browser OK: desktop/mobile, seleção, recusa, autorização, consumo, exaustão, bloqueio, reset, sem requisições externas.');
  }finally{
    if(browser)await browser.close();
    await new Promise(resolve=>server.close(resolve));
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
