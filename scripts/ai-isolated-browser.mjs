import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { join } from 'node:path';

async function freePort() {
  return new Promise((resolve,reject)=>{
    const server=createServer();
    server.once('error',reject);
    server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>resolve(port));});
  });
}
// Uses the real login page and teaching component against the disposable
// Supabase instance. No external requests, screenshots or session files.
export async function runIsolatedBrowser({root,origin,anon,email,password,client,env}) {
  let server,browser,stage='startup';
  try {
    const {chromium}=await import('@playwright/test');
    const port=await freePort(), web='http://127.0.0.1:'+port;
    server=spawn(process.execPath,[join(root,'node_modules/vite/bin/vite.js'),'--config',
      join(root,'scripts/vite-ai-isolated.config.mjs'),'--host','127.0.0.1','--port',String(port)],{
      cwd:root,env:{...env,VITE_SUPABASE_URL:origin,VITE_SUPABASE_PUBLISHABLE_KEY:anon},stdio:'ignore',windowsHide:true});
    let ready=false;
    for(let i=0;i<120;i++){
      if(server.exitCode!==null) break;
      try {const r=await fetch(web+'/login',{redirect:'error',signal:AbortSignal.timeout(1000)});if(r.ok){ready=true;break;}}catch{}
      await wait(500);
    }
    if(!ready) return {status:'blocked',reason:'vite_start_failed'};
    try {browser=await chromium.launch({headless:true,args:['--disable-background-networking',
      '--disable-component-update','--no-first-run']});}catch{return {status:'blocked',reason:'chromium_unavailable'};}
    const context=await browser.newContext({serviceWorkers:'block'});
    await context.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.origin!==web&&url.origin!==origin) return route.abort();
      try {
        // Do not let a local response redirect the browser to a remote service.
        const response=await route.fetch({maxRedirects:0});
        if(response.status()>=300&&response.status()<400) return route.abort();
        return route.fulfill({response});
      } catch {return route.abort();}
    });
    await context.routeWebSocket('**/*',socket=>{
      const url=new URL(socket.url());
      const allowed=new Set([web.replace('http:','ws:'),origin.replace('http:','ws:')]);
      if(allowed.has(url.origin)) socket.connectToServer();
      else socket.close();
    });
    stage='login';
    const page=await context.newPage();
    await page.goto(web+'/login');
    await page.getByLabel('Email',{exact:true}).fill(email);
    await page.getByLabel('Contraseña',{exact:true}).fill(password);
    await page.getByRole('button',{name:'Ingresar',exact:true}).click();
    await page.waitForFunction(()=>!!localStorage.getItem('rivastock-auth'),null,{timeout:30000});
    stage='draft';
    await page.goto(web+'/e2e/fixtures/ai-teaching.html');
    const field=page.getByLabel('Mensaje de entrenamiento');
    await field.waitFor({state:'visible',timeout:30000});
    const marker='Borrador desde navegador aislado';
    await field.fill(marker);
    let saved=false;
    for(let i=0;i<60;i++){
      const result=await client.rpc('ai_training_draft_manage',{p_source:null});
      if(!result.error&&result.data?.text===marker){saved=true;break;}
      await wait(500);
    }
    assert.ok(saved,'draft_not_persisted');
    await page.reload();
    await page.waitForFunction(text=>document.querySelector('[aria-label="Mensaje de entrenamiento"]')?.value===text,
      marker,{timeout:30000});
    stage='responsive';
    for(const width of [320,390,768,1440]){
      await page.setViewportSize({width,height:900});
      const noOverflow=await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1);
      assert.ok(noOverflow,'horizontal_overflow');
    }
    await context.close();
    return {status:'passed_isolated_flow',scope:'login_and_persistent_teaching_draft_browser'};
  } catch {return {status:'failed',stage,scope:'login_and_persistent_teaching_draft_browser'};}
  finally {
    if(browser) await browser.close().catch(()=>{});
    if(server&&!server.killed) server.kill();
  }
}
