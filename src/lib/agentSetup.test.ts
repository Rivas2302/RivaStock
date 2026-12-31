import { describe, expect, it } from 'vitest';
import { advanceAgentSetup, initialAgentSetup } from './agentSetup';

describe('configuración guiada de agentes',()=>{
  it('prepara nombre, objetivo y área sin otorgar permisos',()=>{
    const named=advanceAgentSetup(initialAgentSetup,'Ventas Norte')!;
    const goal=advanceAgentSetup(named,'Comparar productos según el presupuesto')!;
    expect(advanceAgentSetup(goal,'Ventas')).toEqual({
      step:'review',name:'Ventas Norte',goal:'Comparar productos según el presupuesto',area:'ventas',
    });
  });
  it('acepta el área con acentos y rechaza áreas desconocidas',()=>{
    const area={...initialAgentSetup,step:'area' as const};
    expect(advanceAgentSetup(area,'Administración')?.area).toBe('administracion');
    expect(advanceAgentSetup(area,'Terminal')).toBeNull();
  });
  it('rechaza nombres vacíos y objetivos demasiado largos',()=>{
    expect(advanceAgentSetup(initialAgentSetup,' ')).toBeNull();
    expect(advanceAgentSetup({...initialAgentSetup,step:'goal'},'x'.repeat(1201))).toBeNull();
  });
});
