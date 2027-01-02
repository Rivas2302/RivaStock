import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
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
export async function runIsolatedBrowser({root,origin,anon,email,password,client,second,env}) {
  let server,browser,stage='startup',diagnostic;
  try {
    stage='prepare_local_ocr';
    const assets=spawnSync(process.execPath,[join(root,'scripts/copy-tesseract-assets.mjs')],{
      cwd:root,env,stdio:'ignore',windowsHide:true,timeout:30000});
    if(assets.error||assets.status!==0) return {status:'blocked',reason:'ocr_assets_unavailable'};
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
      '--disable-component-update','--no-first-run','--use-fake-device-for-media-stream']});}catch{return {status:'blocked',reason:'chromium_unavailable'};}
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
    const ocrNetwork={requested:0,failed:0,statusErrors:0,workerErrors:0};
    const isOcrAsset=url=>{try{return new URL(url).pathname.startsWith('/tesseract/');}catch{return false;}};
    context.on('request',request=>{if(isOcrAsset(request.url()))ocrNetwork.requested++;});
    context.on('requestfailed',request=>{if(isOcrAsset(request.url()))ocrNetwork.failed++;});
    context.on('response',response=>{if(isOcrAsset(response.url())&&response.status()>=400)ocrNetwork.statusErrors++;});
    const page=await context.newPage();
    page.on('pageerror',error=>{if(/worker|tesseract|wasm/i.test(error.message))ocrNetwork.workerErrors++;});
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
    // Exercise the real attachment readers, including the local PDF worker and OCR.
    const {jsPDF}=await import('jspdf');
    const {zipSync,strToU8}=await import('fflate');
    const pdf=new jsPDF(); pdf.text('Garantia de 30 dias',20,20);
    const xml='<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Garantia de 30 dias</w:t></w:r></w:p></w:body></w:document>';
    const word=zipSync({'[Content_Types].xml':strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
      '_rels/.rels':strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>'),
      'word/document.xml':strToU8(xml)});
    const image=await page.evaluate(()=>{
      const canvas=document.createElement('canvas');canvas.width=900;canvas.height=180;
      const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,900,180);
      ctx.fillStyle='black';ctx.font='bold 70px Arial';ctx.fillText('GARANTIA 30 DIAS',25,110);
      return canvas.toDataURL('image/png').split(',')[1];
    });
    const upload=page.locator('input[type="file"]').last();
    for(const [stageName,name,mime,bytes] of [
      ['pdf','guia.pdf','application/pdf',Buffer.from(pdf.output('arraybuffer'))],
      ['docx','guia.docx','application/vnd.openxmlformats-officedocument.wordprocessingml.document',Buffer.from(word)],
      ['image_ocr','guia.png','image/png',Buffer.from(image,'base64')]
    ]) {
      stage=stageName;
      await upload.setInputFiles({name,mimeType:mime,buffer:bytes});
      const extracted=page.getByLabel('Texto extraído para revisar');
      try {await extracted.waitFor({state:'visible',timeout:120000});}
      catch(error) {
        const alert=await page.getByRole('alert').allTextContents().catch(()=>[]);
        diagnostic={...(stage==='image_ocr'?{ocrNetwork}:{}),kind:alert.length?'attachment_reader_error':'reader_timeout',
          error_type:error.name==='TimeoutError'?'timeout':'other'};
        throw error;
      }
      stage=stageName+'_text';
      const text=(await extracted.inputValue()).normalize('NFD').replace(/[\u0300-\u036f]/g,'');
      assert.match(text,/garantia/i);
      assert.match(text,/30/);
      await page.getByRole('button',{name:'Descartar',exact:true}).click();
    }
    stage='invalid_attachment';
    await upload.setInputFiles({name:'invalido.pdf',mimeType:'application/pdf',buffer:Buffer.from('no es un PDF')});
    await page.getByRole('alert').filter({hasText:'El archivo no es un PDF válido'}).waitFor({timeout:30000});
    stage='slow_search';
    const search=await page.evaluate(async()=>{
      const {createKnowledgeSearch}=await import('/src/lib/knowledge/search.ts');
      const {supabase}=await import('/src/lib/supabase.ts');
      let requested=false,polls=0;
      const api=createKnowledgeSearch({
        getBridgeState:async()=>({state:'idle'}),
        requestSearch:async(query,filters,topK)=>{
          const {data,error}=await supabase.rpc('knowledge_request_search',{p_query:query,p_filters:filters,p_top_k:topK});
          if(error) throw error; requested=true; return data;
        },
        readSearch:async(id,signal)=>{
          polls++;
          const {data,error}=await supabase.from('knowledge_search_requests').select('status,results,error')
            .eq('id',id).abortSignal(signal).maybeSingle();
          if(error) throw error; return data;
        },
        searchText:async(query,filters,topK)=>{
          const {data,error}=await supabase.rpc('knowledge_search_chunks_text',{p_query:query,p_filters:filters,p_top_k:topK});
          if(error) throw error; return data;
        },
        sleep:(ms)=>new Promise(resolve=>setTimeout(resolve,ms)),now:()=>Date.now()
      });
      const start=Date.now(),result=await api.semanticSearch('plazo');
      return {requested,polls,elapsed:Date.now()-start,mode:result.mode,count:result.results.length,notice:!!result.notice};
    });
    assert.ok(search.requested&&search.polls>1&&search.elapsed>=9500&&search.mode==='keyword'&&search.count>0&&search.notice);
    stage='microphone_denied';
    const cdp=await context.newCDPSession(page);
    const {targetInfo}=await cdp.send('Target.getTargetInfo');
    await cdp.send('Browser.setPermission',{permission:{name:'microphone'},setting:'denied',
      origin:web,browserContextId:targetInfo.browserContextId});
    const denied=await page.evaluate(async()=>{
      const permission=await navigator.permissions.query({name:'microphone'});
      try {const stream=await navigator.mediaDevices.getUserMedia({audio:true});stream.getTracks().forEach(t=>t.stop());
        return {permission:permission.state,access:'granted'};}
      catch(error){return {permission:permission.state,access:error?.name??'denied'};}
    });
    await cdp.detach();
    if(denied.permission!=='denied'||denied.access==='granted') {
      diagnostic={kind:'unexpected_microphone_result',
        result:['prompt','granted','denied'].includes(denied.permission)?denied.permission:'other'};
    }
    assert.equal(denied.permission,'denied');
    assert.notEqual(denied.access,'granted');
    // Recognition may contact an external browser service. Exercise the UI error
    // handler without starting that service after verifying the real permission.
    await page.evaluate(()=>{
      window.SpeechRecognition=class {
        start(){setTimeout(()=>{this.onerror?.({error:'not-allowed'});this.onend?.();},0);}
        stop(){} abort(){}
      };
    });
    await page.getByRole('button',{name:'Dictar',exact:true}).click();
    await page.getByRole('alert').filter({hasText:'No se pudo dictar (not-allowed)'}).waitFor({timeout:10000});
    stage='account_switch';
    await page.getByRole('button',{name:'Cerrar sesión de prueba'}).click();
    await page.getByLabel('Email',{exact:true}).fill(second.email);
    await page.getByLabel('Contraseña',{exact:true}).fill(second.password);
    await page.getByRole('button',{name:'Ingresar',exact:true}).click();
    await page.waitForFunction(id=>{
      try { return JSON.parse(localStorage.getItem('rivastock-auth')??'null')?.user?.id===id; }
      catch { return false; }
    },second.owner,{timeout:30000});
    await page.goto(web+'/e2e/fixtures/ai-teaching.html');
    await field.waitFor({state:'visible',timeout:30000});
    await page.waitForFunction(text=>document.querySelector('[aria-label="Mensaje de entrenamiento"]')?.value!==text,
      marker,{timeout:30000});
    assert.notEqual(await field.inputValue(),marker);
    await context.close();
    return {status:'passed_isolated_flow',scope:'login_draft_attachments_and_account_switch_browser'};
  } catch(error) {return {status:'failed',stage,diagnostic:diagnostic??{kind:error.code==='ERR_ASSERTION'?'assertion_failed':error.name==='TimeoutError'?'timeout':'browser_error'},scope:'isolated_browser'};}
  finally {
    if(browser) await browser.close().catch(()=>{});
    if(server&&!server.killed) server.kill();
  }
}
