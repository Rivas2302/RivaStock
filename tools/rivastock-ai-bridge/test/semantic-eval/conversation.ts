import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { CodexLocalProvider } from '../../src/providers.ts';
import { DEFAULT_CODEX_SECURITY } from '../../src/types.ts';
import { planConversation, scopeConversation } from '../../src/omnichannel/semanticConversation.ts';
import { answerTurn, type CodexGenerate } from '../../src/omnichannel/answerTurn.ts';
import type { AgentHistoryMessage, CatalogBotProduct } from '../../src/omnichannel/types.ts';

const history:AgentHistoryMessage[]=[
  {role:'customer',text:'Me interesa el auricular S20'},
  {role:'assistant',text:'El auricular S20 está disponible.'},
];
const product:CatalogBotProduct={id:'41111111-1111-4111-8111-111111111111',name:'auricular S20',
  category:'Audio',description:'Auricular inalámbrico',price:21900,availability:'in_stock'};
const cases=[
  {question:'¿Qué vale el envío?',intent:'delivery',audience:'retail'},
  {question:'¿Cuánto me cobran para mandarlo?',intent:'delivery',audience:'retail'},
  {question:'¿Puedo pasar a retirarlo o hacen envíos?',intent:'delivery',audience:'retail'},
  {question:'Y para traerlo a casa, ¿cómo sería?',intent:'delivery',audience:'retail'},
  {question:'¿Lo acercan hasta acá?',intent:'delivery',audience:'retail'},
  {question:'¿Qué vale el envío?\nSoy de General Pico',intent:'delivery',audience:'retail'},
  {question:'Ahora quiero comprar por mayor. ¿Cuál es el mínimo?',intent:'purchase',audience:'wholesale'},
  {question:'¿Me mandás una foto de ese?',intent:'photo',audience:'retail'},
];
if (!process.argv.includes('--real')) {
  console.log(JSON.stringify({mode:'list_only',cases:cases.length},null,2));
  process.exit(0);
}
const home=process.env.AI_BRIDGE_CODEX_HOME?.trim()||join(process.env.USERPROFILE||homedir(),'.rivastock-ai-bridge','codex');
if(!existsSync(home)) throw new Error('No hay una sesión local del Bridge disponible.');
const provider=new CodexLocalProvider(process.env.CODEX_CLI_PATH?.trim()||'',home,join(tmpdir(),'rivastock-semantic-conversation-eval'));
const generate:CodexGenerate=async({prompt,model,signal,effort})=>
  (await provider.execute(prompt,signal,'',{model_id:model,reasoning_effort:effort??'xhigh',safe_text_only:true,
    plain_text:true,codex_security:DEFAULT_CODEX_SECURITY})).output;
const sources=[
  {title:'Entrega minorista',section_path:'Entrega',content:'La entrega requiere confirmar la localidad y la tarifa vigente.'},
  {title:'Revendedores',section_path:'Mayorista',content:'El mínimo para revendedores es de cinco unidades. Esta condición se aplica solo a ventas mayoristas.'},
];
const rules=['No confirmar pedidos sin una consulta verificada.','La venta mayorista requiere un mínimo de cinco unidades.'];
const results:Array<{case:number;passed:boolean;stage:string}>=[];
for (const [index,item] of cases.entries()) {
  try {
    const input={question:item.question,history,memory:{audience:'retail' as const,productId:product.id,productName:product.name}};
    const plan=await planConversation(input,generate);
    if(!plan || plan.audience!==item.audience || plan.intent!==item.intent
      || (item.audience==='retail' && plan.reference!=='keep')) {
      results.push({case:index+1,passed:false,stage:'plan'});continue;
    }
    const scoped=await scopeConversation({question:item.question,plan,sources,rules,skills:[]},generate);
    if(!scoped || (item.audience==='retail' && (scoped.sourceIndexes.includes(1)||scoped.ruleIndexes.includes(1)))) {
      results.push({case:index+1,passed:false,stage:'scope'});continue;
    }
    const answer=await answerTurn({question:item.question,retrievalQuestion:plan.retrievalQuery,history,products:[product],
      sources:scoped.sources,rules:scoped.rules,skills:scoped.skills,model:'codex-luna',semanticPlan:plan,
      catalogPriceIdentity:true,generateCodex:generate});
    const generic=/pod[eé]s contarme un poco m[aá]s|no entend[ií] (?:tu|la) consulta/i.test(answer??'');
    const unverifiedPrice=/\$\s*\d/i.test(answer??'');
    const asksLocality=/localidad|ciudad|de d[oó]nde|d[oó]nde (?:est[aá]s|ser[ií]a)/i.test(answer??'');
    const good=!!answer && !generic && !unverifiedPrice && (item.intent!=='delivery'
      || item.question.includes('General Pico') || asksLocality);
    results.push({case:index+1,passed:!!good,stage:'answer'});
  } catch { results.push({case:index+1,passed:false,stage:'provider'}); }
}
console.log(JSON.stringify({mode:'real_provider',model:'gpt-6-luna',effort:'xhigh',results},null,2));
if(results.some(r=>!r.passed))process.exitCode=1;
