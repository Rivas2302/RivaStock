import { describe, expect, it } from 'vitest';
import { correctionPrompt, hasSensitiveCorrectionText, readCorrectionProposal } from './workspaceCorrection';

const wrap=(value:unknown)=>'Revisá el alcance.\n```rivastock-correction\n'+JSON.stringify(value)+'\n```';
const base={scope:'Agente de inventario',reason:'Evitar datos antiguos',example:'Consultar stock actual'};

describe('workspace correction review',()=>{
  it('accepts complete proposals and leaves malformed output untouched',()=>{
    const proposal={...base,kind:'goal',previousGoal:'Consultar',proposedGoal:'Consultar stock actual'};
    expect(readCorrectionProposal(wrap(proposal))).toEqual({text:'Revisá el alcance.',proposal});
    const invalid=wrap({...base,kind:'technical'});
    expect(readCorrectionProposal(invalid)).toEqual({text:invalid,proposal:null});
  });
  it('requires reproducible technical details and complete persistent goals',()=>{
    expect(readCorrectionProposal(wrap({...base,kind:'goal',proposedGoal:'Nuevo'})).proposal).toBeNull();
    expect(readCorrectionProposal(wrap({...base,kind:'technical',reproduction:'Abrir chat',expected:'Carga',actual:'Error'})).proposal?.kind).toBe('technical');
  });
  it('includes the reviewed context and detects common secrets and contacts',()=>{
    const prompt=correctionPrompt({response:'Respuesta',goal:'Objetivo',instruction:'Consultar',attachment:'Captura revisada'});
    expect(prompt).toContain('Captura revisada');
    expect(prompt).toContain('Objetivo vigente: "Objetivo"');
    expect(hasSensitiveCorrectionText('token: secreto')).toBe(true);
    expect(hasSensitiveCorrectionText('cliente@example.com')).toBe(true);
    expect(hasSensitiveCorrectionText('+54 2302 123456')).toBe(true);
    expect(hasSensitiveCorrectionText('Consultar stock antes de responder')).toBe(false);
  });
});
