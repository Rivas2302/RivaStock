export const workspaceAgentTemplates = [
  {name:'Asistente general',destination:'interno',goal:'Ayudá al equipo con consultas internas del negocio. Verificá los datos en RivaStock y señalá lo que falte.',
    tools:['negocio_resumen','conocimiento_buscar']},
  {name:'Ventas',destination:'ventas',goal:'Consultá ventas y productos para ayudar al equipo comercial. Revalidá precios y disponibilidad antes de proponer cambios.',
    tools:['productos_buscar','producto_ver','ventas_resumen','ventas_listar','productos_mas_vendidos','conocimiento_buscar']},
  {name:'Inventario',destination:'stock',goal:'Consultá el inventario y sus movimientos. Informá las variantes y cantidades verificadas, junto con los datos faltantes.',
    tools:['productos_buscar','producto_ver','categorias_listar','stock_movimientos','conocimiento_buscar']},
  {name:'Análisis del negocio',destination:'administracion',goal:'Analizá ventas, inventario y flujo de caja con datos actuales. Explicá ingresos, gastos, fuentes, límites y períodos consultados.',
    tools:['negocio_resumen','ventas_resumen','productos_mas_vendidos','productos_buscar','caja_resumen','caja_movimientos','caja_cierres','conocimiento_buscar']},
] as const;
