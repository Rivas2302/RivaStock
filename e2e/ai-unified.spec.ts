import { expect, test, type Page, type Route } from '@playwright/test';

const version='20000000-0000-4000-8000-000000000001';
async function fixture(page:Page){
  const calls:Array<{name:string;body:Record<string,unknown>}>=[];
  let status='testing';
  let skill=true;
  const headers={'access-control-allow-origin':'*','access-control-allow-methods':'GET,POST,OPTIONS',
    'access-control-allow-headers':'authorization,apikey,content-type,prefer,x-client-info,accept-profile,content-profile'};
  const reply=(route:Route,json:unknown,status=200)=>route.fulfill({status,headers,json});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.hostname==='127.0.0.1')return route.continue();
    if(url.hostname!=='rivastock-test.invalid')return route.abort();
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers});
    const name=url.pathname.split('/').pop()!;
    const body=(route.request().postDataJSON()??{}) as Record<string,unknown>;
    calls.push({name,body});
    if(name==='ai_document_source_manage')return reply(route,[{version_id:version,destination:'ventas'}]);
    if(name==='ai_skill_manage'){
      if(body.p_action!=='list')return reply(route,{message:'No se permite guardar directamente'},400);
      return reply(route,skill?[{version_id:version,destination:'ventas',revision:'30000000-0000-4000-8000-000000000001',
        description:'Garantías',conditions:['garantía']}]:[]);
    }
    if(name==='ai_change_manage'){
      if(body.p_action==='review')status='reviewed';
      if(body.p_action==='apply'){status='applied';skill=false;}
      return reply(route,{id:'change',status,simulation_id:'sim',checks:[],stale:false});
    }
    if(name==='ai_teaching_simulation_manage')return reply(route,{status:'completed',
      result:{current:[{question:'¿Tiene garantía?',answer:'Solicitar comprobante'}],
        candidate:[{question:'¿Tiene garantía?',answer:'Consultar al operador'}]}});
    return route.abort();
  });
  return calls;
}

test('retirar una Skill requiere revisar y aprobar la comparación',async({page},testInfo)=>{
  const calls=await fixture(page);
  const dark=testInfo.project.name.endsWith('dark');
  await page.goto('/e2e/fixtures/ai-unified.html?theme='+(dark?'dark':'light'));
  await page.getByLabel('Destino').selectOption('ventas');
  await expect(page.getByText('Garantías · garantía')).toBeVisible();
  await page.getByRole('button',{name:'Retirar'}).click();
  await expect(page.getByText('Probar antes de activar')).toBeVisible();
  expect(calls.filter(c=>c.name==='ai_change_manage')).toHaveLength(0);
  await page.getByRole('button',{name:'Iniciar prueba'}).click();
  await expect(page.getByText('Consultar al operador')).toBeVisible();
  await page.getByLabel('Frase esperada en la propuesta').fill('Consultar al operador');
  await page.getByRole('button',{name:'Confirmar revisión'}).click();
  await page.getByRole('button',{name:'Activar cambio'}).click();
  await expect.poll(()=>calls.filter(c=>c.name==='ai_change_manage'&&c.body.p_action==='apply').length).toBe(1);
  const create=calls.find(c=>c.name==='ai_change_manage'&&c.body.p_action==='create');
  expect(create?.body.p_payload).toMatchObject({destination:'ventas',operation:'remove',version_id:version});
  expect(calls.filter(c=>c.name==='ai_skill_manage'&&c.body.p_action!=='list')).toHaveLength(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(await page.evaluate(()=>innerWidth));
});

test('una persona sin permiso no puede retirar una Skill',async({page})=>{
  const calls=await fixture(page);
  await page.goto('/e2e/fixtures/ai-unified.html?readonly=1');
  await page.getByLabel('Destino').selectOption('ventas');
  await expect(page.getByRole('button',{name:'Retirar'})).toBeDisabled();
  expect(calls.filter(c=>c.name==='ai_change_manage')).toHaveLength(0);
});
