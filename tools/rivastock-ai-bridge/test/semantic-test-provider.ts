import type { CodexGenerate } from '../src/omnichannel/answerTurn.ts';

// The worker integration tests exercise routing and validation with a fake
// provider. Real Luna quality is evaluated separately against isolated turns.
export function semanticTestProvider(answer:CodexGenerate):CodexGenerate {
  return async request=>{
    const {prompt}=request;
    if(prompt.startsWith('Analizá el turno comercial')) {
      const line=prompt.split('\n').find(x=>x.startsWith('DATOS DE CONVERSACIÓN: '))!;
      const data=JSON.parse(line.slice('DATOS DE CONVERSACIÓN: '.length));
      return JSON.stringify({intent:'information',audience:'retail',audienceQuote:'',productQuery:'',productQuote:'',
        reference:'none',selected:false,locality:'',localityQuote:'',retrievalQuery:data.question || 'consulta comercial'});
    }
    if(prompt.startsWith('Clasificá cada fuente comercial')) {
      const line=prompt.split('\n').find(x=>x.startsWith('FUENTES: '))!;
      const data=JSON.parse(line.slice('FUENTES: '.length));
      const entries=(items:unknown[])=>items.map((_,index)=>({index,scope:'shared',relevant:true}));
      return JSON.stringify({sources:entries(data.sources),rules:entries(data.rules),skills:entries(data.skills)});
    }
    return answer(request);
  };
}
