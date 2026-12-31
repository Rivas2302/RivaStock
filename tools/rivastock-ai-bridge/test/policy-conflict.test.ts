import test from 'node:test';
import assert from 'node:assert/strict';
import { conflictingPolicyNotice } from '../src/omnichannel/policyConflict.ts';
import { answerTurn } from '../src/omnichannel/answerTurn.ts';

const source = (content: string, section_path = 'Cambios') => ({ title: 'Política', section_path, content });
test('conflicting explicit policy periods require confirmation before generation', async () => {
  const sources = [source('El plazo es de 10 días.'), source('El plazo es de 30 días. Pendiente de aprobación.')];
  const notice = conflictingPolicyNotice('¿Cuál es el plazo de cambio?', sources);
  assert.match(notice!, /confirmar/);
  let called = false;
  const answer = await answerTurn({ question:'¿Cuál es el plazo de cambio?', retrievalQuestion:'¿Cuál es el plazo de cambio?',
    history:[], sources, products:[], model:'codex-luna', generateCodex:async()=>{ called=true; return 'Incorrecto'; } });
  assert.equal(answer, notice);
  assert.equal(called, false);
});
test('does not compare different policies, units or qualified conditions', () => {
  assert.equal(conflictingPolicyNotice('¿Plazo de cambio?', [source('El plazo es de 10 días.'), source('El plazo es de 30 días.', 'Garantía')]), null);
  assert.equal(conflictingPolicyNotice('¿Plazo de cambio?', [source('El plazo es de 1 mes.'), source('El plazo es de 30 días.')]), null);
  assert.equal(conflictingPolicyNotice('¿Plazo de cambio?', [source('El plazo es de 10 días para compras web.'), source('El plazo es de 30 días.')]), null);
  assert.equal(conflictingPolicyNotice('¿Plazo de cambio?', [source('El plazo es de 10 días.'), source('El plazo de cambio es de 10 días.')]), null);
  assert.match(conflictingPolicyNotice('¿Plazo de cambio?', [source('El plazo es de 1 mes.'), source('El plazo es de 2 meses.')])!, /confirmar/);
});
