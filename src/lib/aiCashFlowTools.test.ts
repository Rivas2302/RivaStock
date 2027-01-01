import { expect, it } from 'vitest';
import { findReadTool, validateReadToolArguments } from '../../tools/rivastock-ai-bridge/src/mcp/toolDefinitions';
import { makeToolDeliverable } from '../../supabase/functions/_shared/aiToolDeliverable';

it('validates the cash read contracts', () => {
  const period={desde:'2026-11-01',hasta:'2026-11-30'};
  for (const name of ['caja_resumen','caja_movimientos','caja_cierres']) {
    const tool=findReadTool(name)!;
    expect(tool.module).toBe('cash');
    expect(validateReadToolArguments(tool,period)).toBe(true);
    expect(validateReadToolArguments(tool,{})).toBe(false);
    expect(validateReadToolArguments(tool,{...period,owner:'other'})).toBe(false);
  }
  const movements=findReadTool('caja_movimientos')!;
  expect(validateReadToolArguments(movements,{...period,tipo:'Gasto',estado:'Pagado',pagina:2})).toBe(true);
  expect(validateReadToolArguments(movements,{...period,estado:'Otro'})).toBe(false);
  expect(validateReadToolArguments(movements,{...period,pagina:0})).toBe(false);
});

it('projects cash results into a linked table', () => {
  expect(makeToolDeliverable('caja_resumen',{gastos_por_categoria:[{categoria:'Transporte',monto:150,cantidad:2}]}))
    .toMatchObject({kind:'table',module:'caja',rows:[{categoria:'Transporte',monto:150,cantidad:2}]});
  expect(makeToolDeliverable('caja_movimientos',{items:[{fecha:'2026-11-03',descripcion:'Nafta',monto:100}]}))
    .toMatchObject({kind:'table',module:'caja',rows:[{fecha:'2026-11-03',descripcion:'Nafta',monto:100}]});
});

it('validates additional business reads and requires complete date ranges', () => {
  for (const [name,module] of [
    ['presupuestos_listar','quotes'],['proveedores_buscar','suppliers'],
    ['compras_proveedor_listar','supplierOrders'],['ingresos_stock_listar','intake'],
    ['cuenta_cliente_movimientos','customers'],
  ]) {
    const tool=findReadTool(name)!;
    expect(tool.module).toBe(module);
    expect(validateReadToolArguments(tool,{texto:'consulta',pagina:1})).toBe(true);
  }
  const quotes=findReadTool('presupuestos_listar')!;
  expect(validateReadToolArguments(quotes,{desde:'2026-11-01'})).toBe(false);
  expect(validateReadToolArguments(quotes,{desde:'2026-02-30',hasta:'2026-03-01'})).toBe(false);
});
