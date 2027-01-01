import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isWorkspaceCorrectionRequest } from '../src/workspaceCorrection.ts';

test('excludes correction excerpts from automatic shared-memory processing',()=>{
  assert.equal(isWorkspaceCorrectionRequest('Modo de corrección del agente.\nTexto revisado: captura'),true);
  assert.equal(isWorkspaceCorrectionRequest('Recordá consultar el stock'),false);
  assert.equal(isWorkspaceCorrectionRequest('La frase Modo de corrección del agente. aparece después'),false);
});
