import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { findReadTool, READ_TOOLS, validateReadToolArguments } from '../../tools/rivastock-ai-bridge/src/mcp/toolDefinitions';

it('keeps the Edge and Bridge tool registries byte-identical', () => {
  const bridge = readFileSync('tools/rivastock-ai-bridge/src/mcp/toolDefinitions.ts', 'utf8').replace(/\r\n/g, '\n');
  const edge = readFileSync('supabase/functions/_shared/aiToolDefinitions.ts', 'utf8').replace(/\r\n/g, '\n');
  expect(edge).toBe(bridge);
  expect(new Set(READ_TOOLS.map(tool => tool.name)).size).toBe(READ_TOOLS.length);
  expect(READ_TOOLS.map(tool => tool.name)).toEqual(expect.arrayContaining(['skills_buscar', 'skill_leer', 'agente_consultar']));
  expect(bridge).toContain("name: 'previsualizar_cambio'");
  expect(bridge).toContain('readOnlyHint: true, destructiveHint: false, idempotentHint: true');
});

it('validates input shapes and keeps read-only MCP annotations', async () => {
  const tool = findReadTool('pedido_ver');
  expect(tool).toBeDefined();
  expect(validateReadToolArguments(tool!, { codigo: 'P-0001' })).toBe(true);
  expect(validateReadToolArguments(tool!, {})).toBe(false);
  expect(validateReadToolArguments(tool!, { codigo: 'P-0001', proveedor: 'internal' })).toBe(false);
  const moduleSource = readFileSync('tools/rivastock-ai-bridge/src/mcp/toolDefinitions.ts', 'utf8');
  expect(moduleSource).toContain('readOnlyHint: true, destructiveHint: false, idempotentHint: true');
});

it('accepts bounded availability and price filters for product searches',()=>{
  const tool=findReadTool('productos_buscar')!;
  expect(validateReadToolArguments(tool,{texto:'auriculares',stock_min:1,precio_max:30000})).toBe(true);
  expect(validateReadToolArguments(tool,{stock_min:-1})).toBe(false);
  expect(validateReadToolArguments(tool,{precio_max:0})).toBe(false);
  expect(validateReadToolArguments(tool,{precio_max:3.5})).toBe(false);
});
