// Isolated visual test. RPCs are mocked and no channel messages are sent.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
const require=createRequire(process.env.RIVASTOCK_TEST_MODULE_ROOT
  ? resolve(process.env.RIVASTOCK_TEST_MODULE_ROOT,'package.json') : import.meta.url);
const {build}=require('esbuild');
const {chromium}=require('playwright');
const root=process.cwd();
const fixture={
  enabled:true,linked:true,can_read_customer:true,customer_name:'Ana Prueba',brief_protected:false,job_state:'idle',
  brief:{need:'Consultar entrega',discussed:'Auriculares azules',agreed:'',pending:'Confirmar horario'},
  facts:[{key:'address',value:'San Martín 123',verification:'confirmed',origin:'ai',protected:false,blocked:false,
    observed_at:'2027-01-01T12:00:00Z',source_message_id:null}],
  notes:[{id:'note-1',body:'Confirmar horario',category:'seguimiento',verification:'unverified',origin:'ai',
    pinned:false,resolved:false,created_at:'2027-01-01T12:00:00Z',source_message_id:null}],history:[],
};
const bundle=await build({stdin:{contents:`
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import Panel from './src/components/omnichannel/ClientIntelligencePanel';
  import './src/styles/omni-inbox.css';
  createRoot(document.getElementById('root')).render(<div className="omni-inbox"><div className="omni-details"><Panel conversation="test" canWrite={true}/></div></div>);
`,resolveDir:root,loader:'tsx'},bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',outfile:'preview.js',
  nodePaths:process.env.RIVASTOCK_TEST_MODULE_ROOT?[resolve(process.env.RIVASTOCK_TEST_MODULE_ROOT,'node_modules')]:[],
  plugins:[{name:'mock-rpc',setup(b){
    b.onResolve({filter:/lib\/omnichannel\/api$/},()=>({path:'rpc',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:
      'const data='+JSON.stringify(fixture)+';export async function rpc(name,args){if(args.p_action==="note_edit"){Object.assign(data.notes[0],args.p_payload);} return args.p_action==="read"?structuredClone(data):{ok:true};}'}));
  }}]});
const js=bundle.outputFiles.find(f=>f.path.endsWith('.js')).text;
const css=bundle.outputFiles.find(f=>f.path.endsWith('.css')).text;
const browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_PATH}:{})});
try{
  for(const [width,dark] of [[1280,false],[375,true]]){
    const page=await browser.newPage({viewport:{width,height:850}});
    await page.setContent('<html class="'+(dark?'dark':'')+'"><body><div id="root"></div></body></html>');
    await page.addStyleTag({content:css+'\n#root{max-width:380px;margin:auto} .omni-inbox .omni-details{position:static;width:100%;height:auto;display:block}'});
    await page.addScriptTag({content:js});
    await page.getByText('San Martín 123').waitFor();
    assert.equal(await page.getByText('Consultar entrega').count(),1);
    await page.getByRole('tab',{name:'Notas'}).click();
    await page.getByRole('button',{name:'Fijar',exact:true}).click();
    await page.getByText('Fijada',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Editar',exact:true}).click();
    await page.getByRole('textbox',{name:'Nota'}).fill('Seguimiento corregido');
    await page.getByRole('button',{name:'Guardar',exact:true}).click();
    await page.getByText('Seguimiento corregido',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.close();
  }
  console.log('UI OK: escritorio claro y móvil oscuro, edición y fijado con RPC simulado.');
}finally{await browser.close();}
