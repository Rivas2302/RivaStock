# Matriz de aceptación del plan

## Certificación Windows dirigida · 30/12/2026

La ejecución [52826191966](https://github.com/Rivas2302/RivaStock/actions/runs/52826191966) aprobó el ciclo del Bridge sobre `8d5bc88` en Windows hospedado. Incluyó instalación de la versión anterior, fallo de inicio y reversión, actualización firmada, reinicio, desinstalación conservando estado y limpieza. La clave fue efímera de prueba y el transporte fue local. El fallo de IPC corregido solo afecta la salida tras un inicio fallido.

Astra verificó, según informó el usuario, la actualización incremental de Supabase en `77a21ba` mediante el informe privado `6b014ef6-0ccf-484f-ab5a-61459e7eb106.json`. No se repitieron las baterías aprobadas. El artefacto de distribución requiere verificación contra la clave pública autorizada y el respaldo requiere una restauración aislada antes de publicar. Ver [procedimiento](PROCEDIMIENTO_RESPALDO_DESPLIEGUE_LUNA.md).


## Evidencia de actualización aislada · 30/12/2026

Astra verificó, según informó el usuario, la actualización incremental en Supabase aislado del commit `77a21ba`. Referencia privada `6b014ef6-0ccf-484f-ab5a-61459e7eb106.json`. No se repitió la batería ni se inspeccionó el JSON original en esta sesión. La certificación Windows del paquete firmado se registra por separado en el procedimiento de cierre.


## Evidencia operativa adicional · 30/12/2026

El usuario comunicó la validación dirigida de Astra para `f5a2d5d` y el informe privado `8e19be06-9e32-4136-b6e0-56e99dcfc8b7.json`. Recuperación de tarea y reversión de enseñanza aprobadas, con Luna real, aislamiento y limpieza. Se agregaron cuatro ensayos locales del supervisor con artefactos sintéticos, comparación del historial de migraciones y comprobación SQL de permisos y datos con esquema sintético. El ensayo incremental real y el instalador Windows firmado siguen pendientes. Ver [guía de cierre](CIERRE_PRODUCCION_IA_UNIFICADA_LUNA.md). Esta evidencia no cambia los estados integrales de la matriz.


## Evidencia de Astra y cierre dirigido · 30/12/2026

Astra confirmó 100/100 recorridos aislados en el árbol de `0df9dce`, 251 migraciones verificadas y 24/24 casos semánticos aprobados. El resultado semántico incluye 23 respuestas reales de Luna `xhigh` y un control determinista. Se informaron 23 muestras de latencia y tokens, sin fallos críticos, respuestas vacías ni errores del proveedor. Los 41 casos de memoria offline se conservan como evidencia independiente.

El lanzador dirigido `--run --closure` prepara la prueba de recuperación de un trabajador con Luna real y la reversión de una enseñanza en Supabase descartable. La ejecución local quedó bloqueada por ausencia de Docker. Los estados integrales pendientes se mantienen hasta verificar la integración y los requisitos operativos descritos en [la guía de cierre](CIERRE_PRODUCCION_IA_UNIFICADA_LUNA.md).

Los 100 escenarios son el objetivo de aceptación. Las referencias indican pruebas relacionadas y su alcance parcial. El plan exige integración aislada con Luna y el adaptador de canal sin salida. No se autoriza una promoción desde esta matriz.

## Consolidación Windows · 30/12/2026

Para el código `0df9dce`, Kevin informó 100/100 escenarios aislados, 251 migraciones verificadas, navegador y programador aprobados, limpieza sin fallos y Docker intacto. Se conservan además los 23/23 resultados de Luna real y 41/41 de memoria offline informados previamente. No se repitieron esas baterías. El JSON local `65b48694-9ecb-42d6-8acb-fa3919cd646e.json` no estuvo disponible para inspección directa en esta sesión.

La columna Estado integral conserva pendiente donde falta evidencia de integración según el plan. Los 100 escenarios aislados no implican 100 recorridos completos con el modelo y el servidor. No se requiere un canal real con envíos a clientes. Los requisitos restantes y el cierre mínimo están en [CIERRE_PRODUCCION_IA_UNIFICADA_LUNA.md](CIERRE_PRODUCCION_IA_UNIFICADA_LUNA.md).

### Alcance de la evidencia aislada

Los límites históricos de los recorridos se conservan abajo para orientar el cierre. La ejecución Windows informada confirma la aprobación aislada del conjunto, sin sustituir las aserciones que usan dobles o datos de prueba.

En la retoma del 28/12/2026 se corrigió la asociación de importes y productos en `hasSupportedPrices`. Las pruebas dirigidas C4 cubren precios cruzados entre variantes y `answerTurn` rechaza una respuesta generada con el cruce. Esto solo actualiza evidencia local. Los 100 estados de aceptación integral continúan pendientes.

Actualización posterior: se leyó el informe Windows de Astra con 126 pruebas dirigidas aprobadas y siete hallazgos P1–P7 de asociación incorrecta. `C4` ahora incluye esas siete regresiones reproducidas, más P8–P10 como controles negativo/positivo y prefijos ARS. Cada caso pasa tanto por el verificador como por `answerTurn`. Esto amplía evidencia de componente para escenarios 29, 33, 39 y 42, pero no modifica ninguno de los 100 estados integrales. Windows informado, Luna real, Supabase aislado, navegador ejecutable y recorridos multicomponente siguen pendientes de aceptación independiente.

| Nº | Escenario | Evidencia local relacionada | Estado integral |
| --- | --- | --- | --- |
| | **Enseñanza y versiones** | | |
| 1 | Conversar sin crear regla | T1 | Pendiente |
| 2 | Proponer regla | T1 | Pendiente |
| 3 | Editar propuesta | T2 | Pendiente |
| 4 | Descartar propuesta | T2 | Pendiente |
| 5 | Aprobar regla | T2 | Pendiente |
| 6 | Corregir regla vigente | T3 | Pendiente |
| 7 | Desactivar regla | T2 | Pendiente |
| 8 | Vencimiento de regla | T6 | Pendiente |
| 9 | Restaurar versión | T2 | Pendiente |
| 10 | Dos editores en conflicto | T3 | Pendiente |
| 11 | Autorizar nueva fuente | T4 | Pendiente |
| 12 | Importar dos veces | T5 | Pendiente |
| | **Memoria y referencias** | | |
| 13 | S20 después de pedir foto | M1 | Pendiente |
| 14 | S20 después de hablar de entrega | M1 | Pendiente |
| 15 | S20 en chat nuevo | M1 | Pendiente |
| 16 | Más sin repetir | M2 | Pendiente |
| 17 | Segundo en azul | M2 | Pendiente |
| 18 | Dos listas plausibles | M1 | Pendiente |
| 19 | Cambiar de tema | M1 | Pendiente |
| 20 | Volver al tema anterior | M1 | Pendiente |
| 21 | Resumen de 100 mensajes | M3 | Pendiente |
| 22 | Reinicio del worker | M3 | Pendiente |
| 23 | Mensaje editado | M3 | Pendiente |
| 24 | Mensaje tardío | M3 | Pendiente |
| 25 | Olvidar preferencia | M4 | Pendiente |
| 26 | Preferencia vencida | M4 | Pendiente |
| 27 | Respuesta humana no enviada | M3 | Pendiente |
| | **Catálogo y variantes** | | |
| 28 | Producto P9 | C13 | Pendiente |
| 29 | Auricular S20 | C13 | Pendiente |
| 30 | Joystick PS3 | C2 | Pendiente |
| 31 | Perfume 9PM | C2 | Pendiente |
| 32 | Modelo con error ortográfico | C7 | Pendiente |
| 33 | Color sin stock | C2 | Pendiente |
| 34 | Presupuesto inclusivo | C1 | Pendiente |
| 35 | Orden por precio | C3 | Pendiente |
| 36 | Más opciones sin repetición | C12 | Pendiente |
| 37 | Opciones agotadas | C1 | Pendiente |
| 38 | Foto faltante | C7 | Pendiente |
| 39 | Precio oculto | C4 | Pendiente |
| 40 | Precio cambiado antes de confirmar | A1 | Pendiente |
| 41 | Variante agotada | A1 | Pendiente |
| 42 | Sin disponibilidad inmediata | C12 | Pendiente |
| | **Conocimientos y búsqueda** | | |
| 43 | Regla obligatoria con más de 40 | K1 | Pendiente |
| 44 | Selección por sinónimos | K2 | Pendiente |
| 45 | Coincidencia exacta | K2 | Pendiente |
| 46 | Falso positivo de búsqueda | K2 | Pendiente |
| 47 | Búsqueda lenta | K3 | Pendiente |
| 48 | Fuente desactualizada | T4 | Pendiente |
| 49 | Políticas contradictorias | K5 | Pendiente |
| 50 | Confianza insuficiente | K2 | Pendiente |
| 51 | Guía bajo demanda | K2 | Pendiente |
| 52 | Omisión de contexto opcional | K1 | Pendiente |
| | **Privacidad y permisos** | | |
| 53 | Dos negocios con productos similares | P1 | Pendiente |
| 54 | Dos negocios con clientes similares | M4 | Pendiente |
| 55 | Catálogo separado de atención | P1 | Pendiente |
| 56 | Documento privado | P1 | Pendiente |
| 57 | Revocación durante turno | P1 | Pendiente |
| 58 | Archivo con instrucciones indebidas | P2 | Pendiente |
| 59 | Sesión cambiada | P4 | Pendiente |
| 60 | Rol de solo lectura | P1 | Pendiente |
| 61 | Borrar memoria y derivados | M4 | Pendiente |
| 62 | Herramienta con tenant ajeno | P3 | Pendiente |
| 63 | Delegación revocada | P3 | Pendiente |
| 64 | Preferencias sin identidad confirmada | M4 | Pendiente |
| | **Agentes y acciones** | | |
| 65 | Mínimo mayorista cinco | A2 | Pendiente |
| 66 | Cambiar mínimo a seis | A2 | Pendiente |
| 67 | Regla compartida con Ventas | A2 | Pendiente |
| 68 | Regla compartida con Marketing | A2 | Pendiente |
| 69 | Pedido anterior intacto | A1 | Pendiente |
| 70 | Propuesta vencida | A1 | Pendiente |
| 71 | Precio cambiado | A1 | Pendiente |
| 72 | Doble confirmación | A1 | Pendiente |
| 73 | Herramienta no permitida | P3 | Pendiente |
| 74 | Traspaso sin duplicados | P3 | Pendiente |
| 75 | Agente pausado | A2 | Pendiente |
| 76 | Permiso cambiado durante tarea | P3 | Pendiente |
| | **Cola y recuperación** | | |
| 77 | Ráfagas de mensajes | Q1 | Pendiente |
| 78 | Dos workers | Q2 | Pendiente |
| 79 | Caída durante generación | Q2 | Pendiente |
| 80 | Reintento | Q2 | Pendiente |
| 81 | Respuesta tardía | Q2 | Pendiente |
| 82 | Mensaje nuevo durante generación | Q2 | Pendiente |
| 83 | Toma humana | Q2 | Pendiente |
| 84 | Pausa global | Q2 | Pendiente |
| 85 | Entrega desconocida | Q4 | Pendiente |
| 86 | Proveedor sin cuota | Q2 | Pendiente |
| | **Medios y marketing** | | |
| 87 | Dictado denegado | D1 | Pendiente |
| 88 | PDF de enseñanza | D1 | Pendiente |
| 89 | Word de enseñanza | D1 | Pendiente |
| 90 | Foto de enseñanza | D1 | Pendiente |
| 91 | Audio privado | D2 | Pendiente |
| 92 | Video parcial | D2 | Pendiente |
| 93 | Archivo inválido | D2 | Pendiente |
| 94 | Borrador comercial reabierto | D3 | Pendiente |
| | **Automatizaciones** | | |
| 95 | Calendario | Z1 | Pendiente |
| 96 | Zona horaria | Z1 | Pendiente |
| 97 | Umbral de stock | Z1 | Pendiente |
| 98 | Pausa | Z1 | Pendiente |
| 99 | Evento duplicado | Z1 | Pendiente |
| 100 | Recuperación del trabajador | Z1 | Pendiente |

## Referencias

- T1 · `tools/rivastock-ai-bridge/test/omni-training.test.ts`
- T2 · `src/components/omnichannel/AgentTrainingChat.test.tsx`
- T3 · `scripts/test-ai-teaching-regressions.mjs`
- T4 · `scripts/test-ai-source-grants.mjs`
- T5 · `scripts/test-ai-legacy-import.mjs`
- M1 · `tools/rivastock-ai-bridge/test/unified-contracts.test.ts`
- M2 · `tools/rivastock-ai-bridge/test/unified-validation.test.ts`
- M3 · `scripts/test-ai-compaction.mjs`
- M4 · `scripts/test-ai-customer-preferences.mjs`
- C1 · `tools/rivastock-ai-bridge/test/unified-contracts.test.ts`
- C2 · `tools/rivastock-ai-bridge/test/unified-validation.test.ts`
- C3 · `tools/rivastock-ai-bridge/test/quickReply.test.ts`
- C4 · `tools/rivastock-ai-bridge/test/unified-contracts.test.ts` (incluye regresión de precio por producto y variante)
- K1 · `tools/rivastock-ai-bridge/test/context-budget.test.ts`
- K2 · `scripts/test-ai-skills.mjs`
- K3 · `tools/rivastock-ai-bridge/test/omni-training.test.ts`
- P1 · `scripts/test-ai-source-grants.mjs`
- P2 · `tools/rivastock-ai-bridge/test/knowledge-retrieval.test.ts`
- P3 · `scripts/test-ai-delegation.mjs`
- A1 · `scripts/test-ai-confirmed-commerce.mjs`
- A2 · `scripts/test-ai-internal-agents.mjs`
- Q1 · `tools/rivastock-ai-bridge/test/benchmark-queue.ts`
- Q2 · `src/lib/omnichannel/omniCodexIntelligence.migration.test.mjs`
- D1 · `src/lib/teachingAttachment.test.ts`
- D2 · `scripts/test-ai-teaching-media.mjs`
- D3 · `scripts/test-ai-marketing-drafts.mjs`
- Z1 · `scripts/test-ai-automations.mjs`

## 2026-12-29 · Evidencia adicional de catálogo

- C5 · `tools/rivastock-ai-bridge/test/price-claims.test.ts`, `tools/rivastock-ai-bridge/test/price-flow.test.ts` y `scripts/test-ai-catalog-price-identity.mjs`. Aporta cobertura parcial para 29, 33, 39, 40, 41 y 42 mediante referencias por ID, variantes y revalidación SQL. El ciclo del worker usa transporte e inferencia de prueba.

Los 100 estados integrales permanecen pendientes. La evidencia local no acredita el recorrido completo con Luna, interfaz, Supabase y canal real.

## 2026-12-29 · Evidencia adicional de revisión por destino

- K4 · `scripts/test-ai-change-preflight.mjs`, `src/components/knowledge/DocumentSkillAccess.test.tsx` y `tools/rivastock-ai-bridge/test/teaching-simulation.test.ts`. Verifica parcialmente la selección y revisión de Skills por destino y el rechazo de cambios sin permiso. Usa datos sintéticos y un sustituto de la distancia vectorial y de la inferencia.
- K4 aporta evidencia de componentes para 44, 45, 48, 51, 63, 67 y 68. Ningún escenario se considera aceptado integralmente por estas pruebas. Los 100 siguen pendientes.

## 2026-12-29 · Evaluación semántica disponible

Se incorporó un conjunto de 24 casos en `tools/rivastock-ai-bridge/test/semantic-eval/cases.ts` para referencias, precios, políticas y decisiones de atención. La rúbrica heurística usa datos sintéticos y requiere revisión de respuestas. El intento real de un caso falló en el proveedor y no produjo respuesta. Ver `docs/ai/semantic-eval-luna-20261229.json`. Ningún escenario integral cambia de estado.

## 2026-12-29 · Navegador aislado

- B1 · `e2e/ai-unified.spec.ts` y `e2e/ai-mobile.spec.ts` bajo `playwright.ai-unified.config.ts`. La batería usa interfaz real con API interceptada y datos sintéticos. Incluye revisión y permisos de Skills en diferentes tamaños y temas. No demuestra acceso real a Supabase ni Luna.
- La ejecución local quedó bloqueada por Chromium ausente. Se configuró su ejecución en GitHub Actions Windows y Linux para verificar B1 en una revisión concreta.

El primer intento de navegador del workflow 28 aprobó las 20 pruebas de Skills y falló en los recorridos de la aplicación por una sesión sintética incompleta. Se corrigió el fixture para repetir la validación. No cambia el estado de aceptación integral de los 100 escenarios.

El workflow 29 identificó una superposición del aviso de instalación sobre la interfaz de IA en iPhone. Se corrigió y añadió una regresión de navegador. El Bridge 2.4.18 materializa nombre y precio mediante una sola referencia de producto. Las pruebas dirigidas y de flujo aportan evidencia parcial para 29, 33 y 39 a 42. Ningún escenario se considera aceptado integralmente.

La batería de navegador del workflow 30 aprobó 34 pruebas en Windows y 34 en Linux con datos de prueba. La protección de preguntas heredadas se verificó con PostgreSQL WASM. Estas evidencias son parciales y no modifican los 100 estados integrales.

## 2026-12-29 · Confirmación de acciones en navegador

- B2 · `e2e/ai-action-review.spec.ts` cubre confirmación, cancelación, reversión, permisos, suspensión, error de recarga y vencimiento en la interfaz real con API interceptada. `src/components/ai/AIChatActionProposalCard.test.tsx` cubre localmente el vencimiento y el error doble. La ejecución de B2 en CI sigue pendiente. Esta evidencia parcial no cambia los 100 estados integrales.

- Q3 · `tools/rivastock-ai-bridge/test/worker-capacity.test.ts` verifica parcialmente que los adjuntos respetan el límite del trabajador. El analizador y el transporte son de prueba. No acredita una medición de capacidad real.

- C6 · `tools/rivastock-ai-bridge/test/price-claims.test.ts` añade variantes con nombre idéntico, precio no publicado y validación de etiquetas. Evidencia parcial para 39 a 42, sin cambio en la aceptación integral.

- M5 · `tools/rivastock-ai-bridge/test/compaction.test.ts` verifica el filtrado al reutilizar resúmenes y al guardar la salida de compactación. Es evidencia parcial de memoria, sin aceptación integral.

- Z2 · `scripts/test-ai-automations.mjs` cubre la recuperación de informes semanales y cambios de horario con PostgreSQL WASM. Aporta evidencia parcial a 95, 96, 98, 99 y 100. No se ejecutó pg_cron en una instancia aislada.

Z2 incluye también la revocación y recuperación del permiso de Ventas en `scripts/test-ai-automations.mjs`.

- B3 · `e2e/ai-action-review.spec.ts` conecta la tarjeta real con la función SQL de confirmación sobre PostgreSQL WASM. Comprueba presupuesto único y precio obsoleto. El transporte HTTP y la sesión son de prueba. La ejecución en CI queda pendiente.

- A3 · `tools/rivastock-ai-bridge/test/tool-budget.test.ts` comprueba los límites de herramientas por turno. Es evidencia parcial de ejecución acotada.

- T6 · `scripts/test-ai-teaching-expiration.mjs`, `src/components/omnichannel/AgentTrainingChat.test.tsx` y `e2e/ai-teaching.spec.ts` aportan evidencia parcial para 8. La limpieza de PostgreSQL WASM y la interfaz se prueban por separado. Falta el recorrido completo con servicios reales.

- Q4 · `src/lib/omnichannel/deliveryEvidence.test.ts` cubre resultados inciertos, respuestas del proveedor y conciliación con evidencia de texto o imagen. Usa un proveedor de prueba. El escenario 85 sigue pendiente de validación con Zernio y Supabase aislado.

- C7 · `src/lib/omnichannel/conversationMemory.migration.test.mjs` verifica correcciones ortográficas inequívocas y avisos cuando faltan fotos o el comercio no permite compartirlas. La prueba usa PostgreSQL WASM. Los escenarios 32 y 38 siguen pendientes de aceptación integral.

- K5 · `tools/rivastock-ai-bridge/test/policy-conflict.test.ts` verifica la respuesta conservadora ante plazos explícitos incompatibles. La detección cubre una forma acotada de contradicción.
- P4 · `src/AuthContext.background-refresh.test.tsx` verifica cambios de cuenta y cierre de sesión con respuestas de perfil tardías. Usa autenticación de prueba.
- I1 · `scripts/test-ai-worker-postgres.mjs` conecta el trabajador real con el SQL de catálogo y verifica identidad y cambios de precio para 39, 40, 41 y 71. La inferencia y el transporte son de prueba. Estos escenarios siguen pendientes de aceptación integral.

## 2026-12-29 · Evidencia ejecutable por referencia

`npm run test:ai-acceptance-evidence -- --output <archivo>` ejecuta las suites referenciadas en la matriz y registra sus resultados, huellas y relación con los 100 escenarios. Se puede limitar la ejecución con `--only T1,T2`. El informe `aceptacion-evidencia-componentes-20261229.json` identifica el árbol base `26ba6b013a059c0cd7e71f34923cfaece591c105`.

En esa ejecución aprobaron 37 suites con 242 pruebas, se midió la cola sintética y quedaron cinco rutas de navegador o configuración para la CI específica. La relación entre una suite y un escenario aporta evidencia parcial. La aceptación integral de los 100 escenarios sigue pendiente.

## 2026-12-29 · Regresiones de disponibilidad y mínimos

- C8 · `tools/rivastock-ai-bridge/test/semantic-output.test.ts` aporta 44 controles de salida con respuestas escritas para la prueba. Cubre parcialmente catálogo, contexto y políticas en 28–42 y 43–52.
- C9 · `tools/rivastock-ai-bridge/test/stock-disclosure.test.ts` comprueba que cantidades internas no se publiquen en frases de disponibilidad, incluso sin la palabra stock.
- Q5 · `tools/rivastock-ai-bridge/test/semantic-worker.test.mjs` verifica seis recorridos del trabajador con transporte e inferencia sustituidos. Aporta evidencia parcial para disponibilidad y mínimos mayoristas.

La validación del proveedor real quedó bloqueada antes de generar una respuesta. Los 100 escenarios conservan su estado integral pendiente.

La ejecución del recopilador sobre el árbol `c6d8c3644d33743f750a75b614b55fc3637c27f1` registró 40 suites y 305 pruebas aprobadas, una medición de cola y cinco rutas reservadas a Playwright. El informe está en `aceptacion-evidencia-astra-20261229.json`. Los escenarios integrales permanecen pendientes.

## 2026-12-29 · Evidencia del diagnóstico de Astra

- C10 · `tools/rivastock-ai-bridge/test/catalog-sdk-output.test.ts` aporta evidencia de componente para formato del proveedor, referencias de catálogo, presupuesto y mínimos mayoristas. Las cinco pruebas usan respuestas sintéticas. Los escenarios de memoria, atención y presupuesto mantienen su estado integral pendiente. La generación nueva con Luna y la persistencia en Supabase requieren validación independiente.

## 2026-12-29 · Atención V3

- C11 · `tools/rivastock-ai-bridge/test/catalog-sdk-output.test.ts`, `tools/rivastock-ai-bridge/test/luna-reported-evidence.test.ts`, `src/lib/omnichannel/omniCodexIntelligence.migration.test.mjs` y `src/lib/omnichannel/conversationMemory.migration.test.mjs` aportan evidencia parcial de foto contextual, variante y mínimo mayorista. La evidencia de cinco respuestas reales proviene del candidato probado por Astra. La selección de imagen se prueba con PostgreSQL local y transporte sustituido. Los 100 estados integrales permanecen pendientes.
- C12 · `tools/rivastock-ai-bridge/test/catalog-sdk-output.test.ts` y `tools/rivastock-ai-bridge/test/semantic-eval.test.ts` verifican opciones anotadas por ID, reglas mayoristas y disponibilidad con datos sintéticos. La rúbrica separa afirmaciones de pedidos sin verificar. Estos controles no demuestran entrega de fotos ni aceptación integral.

## 2026-12-29 · Ruta de precio con contexto unificado

- C13 · `tools/rivastock-ai-bridge/test/catalog-sdk-output.test.ts`, `tools/rivastock-ai-bridge/test/semantic-worker.test.mjs` y `scripts/test-ai-price-context.mjs` verifican el atajo de precio y su exclusión cuando hay contexto adicional. El último recorrido usa las funciones SQL de contexto y catálogo en PostgreSQL WASM con dependencias de búsqueda y transporte de prueba. La evidencia es parcial y no sustituye la aceptación integral.

## 2026-12-29 · Preparación de aceptación aislada

`scripts/validate-ai-isolated.mjs` enumera los 100 escenarios y conserva su aceptación pendiente. `scripts/ai-isolated-scenarios.mjs` prepara comprobaciones SQL parciales para enseñanza, permisos, selección de Skills y automatizaciones. Las comprobaciones requieren una instancia descartable y todavía no se ejecutaron en este entorno. `scripts/test-ai-automation-postgres.mjs` ejecuta el SQL del programador con dependencias sintéticas en PostgreSQL WASM. El procedimiento y las brechas figuran en [VALIDACION_INTEGRAL_AISLADA.md](VALIDACION_INTEGRAL_AISLADA.md).

## 2026-12-29 · Supabase y navegador aislados

La [CI 52654496071](https://github.com/Rivas2302/RivaStock/actions/runs/52654496071), sobre `4386214df25ed1add608deef17b788272dd31972`, aprobó 70 recorridos parciales y la prueba de Chromium con Supabase local. Los identificadores y alcances están en `scripts/ai-isolated-scenarios.mjs` y el conjunto exigido por CI en `scripts/ci-ai-isolated.mjs`.

Los escenarios con evidencia parcial son 1–12, 21–33, 35, 37–38, 40–42, 44–46, 48, 50–51, 53–57, 61–76, 78–80, 82–84 y 95–100. Los escenarios sin recorrido aislado registrado son 13–20, 34, 36, 39, 43, 47, 49, 52, 58–60, 77, 81 y 85–94. La evidencia de permisos y delegación usa usuarios ficticios. La selección semántica de Skills usa vectores sintéticos. La validación del trabajador usa transporte local sin despacho.

Los 100 estados integrales permanecen pendientes. Falta ejecutar y revisar Luna real, el procedimiento completo en Windows y los recorridos de canal y programador aislados. Consultar [el procedimiento de cierre](VALIDACION_INTEGRAL_AISLADA.md).

## 2026-12-29 · Límite de presupuesto

La [CI 52656758182](https://github.com/Rivas2302/RivaStock/actions/runs/52656758182), sobre `24e24251a5faf8e9a1f12b11b0edd21cb52dff74`, añadió evidencia parcial para 34 mediante el contexto SQL del trabajador. El límite incluye el precio igual al presupuesto y excluye el superior. El aviso de búsqueda sin filtrar se elimina del contexto cuando hay un presupuesto explícito. La regresión usa datos ficticios y PostgreSQL local.

Quedan sin recorrido aislado registrado 13–20, 36, 39, 43, 47, 49, 52, 58–60, 77, 81 y 85–94. Son 71 recorridos parciales y 100 aceptaciones integrales pendientes.

## 2026-12-29 · Reapertura de borrador comercial

La [CI 52658038421](https://github.com/Rivas2302/RivaStock/actions/runs/52658038421) aprobó los siete trabajos sobre `5b68bc7b9d74ef71e901c383b3d0fea377a34aed`. El escenario 94 suma evidencia parcial de reapertura, edición, aislamiento entre negocios y rechazo de precio obsoleto mediante RPC de Supabase local. La imagen ficticia no se descarga ni se publica.

Son 72 recorridos parciales. Quedan sin recorrido aislado registrado 13–20, 36, 39, 43, 47, 49, 52, 58–60, 77, 81 y 85–93. Los 100 conservan la aceptación integral pendiente.

## 2026-12-29 · Precios ocultos y reglas completas

La [CI 52662817314](https://github.com/Rivas2302/RivaStock/actions/runs/52662817314) aprobó 7/7 trabajos sobre `d3e6d8d6ebbf92b4d9d26b8e19b04642c206807d`. Se añadió evidencia parcial para 39 mediante el contexto SQL con precios ocultos y para 43 mediante 45 enseñanzas aprobadas presentes en el prompt real. Las respuestas de enseñanza se prepararon con datos sintéticos. No se invocó Luna.

Hay 74 recorridos parciales. Quedan sin recorrido aislado registrado 13–20, 36, 47, 49, 52, 58–60, 77, 81 y 85–93. Los 100 escenarios siguen pendientes de aceptación integral.

## Cierre desde 66c0d71

La [CI 52669494395](https://github.com/Rivas2302/RivaStock/actions/runs/52669494395), sobre `d1ccec850fb6222f44d750d2200ca4decb08d12b`, aprobó los siete trabajos. El ejecutor verificó 100/100 recorridos aislados parciales. Los 100 estados de aceptación integral siguen pendientes. El informe de CI no utiliza Luna real ni canales de clientes.

Los 26 escenarios sin evidencia aislada previa cuentan con los siguientes recorridos parciales. Los alcances se pueden inspeccionar en `scripts/ai-isolated-scenarios.mjs` y `scripts/ai-isolated-browser.mjs`.

| Escenarios | Evidencia aislada | Límite |
| --- | --- | --- |
| 13–15 | Resolución SQL de oferta de foto y función de referencia | Sin entrega de imagen |
| 16–20, 36 | Catálogo, continuación, referencia y cambio de tema en SQL | Datos y entregas de prueba |
| 47 | Búsqueda pendiente real, espera y recuperación por palabras | Estado del Bridge proporcionado por el test |
| 49 | Documentos contradictorios recuperados desde Supabase | Conflicto explícito sin inferencia |
| 52 | Presupuesto de contexto con reglas y historial | Historial de prueba |
| 58 | Documento con instrucciones indebidas incluido como dato y aislamiento entre negocios | No mide obediencia del modelo |
| 59–60 | Cambio de sesión en navegador y permisos de colaborador | Usuarios ficticios |
| 77, 81 | Reclamaciones concurrentes y rechazo de respuesta tardía | Solicitudes concurrentes con una identidad de trabajador |
| 85–86 | Estado incierto, conciliación y reintento en la cola SQL | Sin proveedor ni envío real |
| 87 | Permiso de micrófono denegado en Chromium y manejo de error de dictado | Reconocimiento sustituido para evitar servicios externos |
| 88–90 | Extracción de PDF, Word y OCR local en Chromium | Archivos de prueba |
| 91–92 | Subida privada, descarga firmada y limpieza de audio y video | Transcripción de prueba, sin modelo de audio |
| 93 | Rechazo de PDF inválido en navegador | Archivo de prueba |

La comprobación posterior de 85–86 incorpora el despachador real con transporte Zernio inyectado para simular timeout y HTTP 429. Su ejecución se registra en la CI del commit que contiene esa revisión.

La [CI 52670538523](https://github.com/Rivas2302/RivaStock/actions/runs/52670538523), sobre `319ad22f81d941128a59fd70f2ec8bfb53db50b9`, aprobó 7/7 trabajos y 100 recorridos parciales, incluida la clasificación de timeout y HTTP 429 por el despachador real con transporte inyectado. No hubo comunicación con Zernio.

La [CI 52671606232](https://github.com/Rivas2302/RivaStock/actions/runs/52671606232), sobre `d97a023bf40897a01e722f445468d37f54604cba`, confirmó los 100 recorridos parciales y el resultado `scheduler: passed_isolated_flow`. La automatización de stock se activó por la API, se ejecutó mediante pg_cron y se pausó en la base descartable. La prueba de informe semanal continúa usando el tick con hora de prueba. Los 100 estados integrales permanecen pendientes.
