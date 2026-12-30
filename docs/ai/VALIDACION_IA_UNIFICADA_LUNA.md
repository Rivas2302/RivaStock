# IA unificada · Validación local

## Certificación Windows dirigida · 30/12/2026

La ejecución [52826191966](https://github.com/Rivas2302/RivaStock/actions/runs/52826191966) aprobó el ciclo del Bridge sobre `8d5bc88` en Windows hospedado. Incluyó instalación de la versión anterior, fallo de inicio y reversión, actualización firmada, reinicio, desinstalación conservando estado y limpieza. La clave fue efímera de prueba y el transporte fue local. El fallo de IPC corregido solo afecta la salida tras un inicio fallido.

Astra verificó, según informó el usuario, la actualización incremental de Supabase en `77a21ba` mediante el informe privado `6b014ef6-0ccf-484f-ab5a-61459e7eb106.json`. No se repitieron las baterías aprobadas. El artefacto de distribución requiere verificación contra la clave pública autorizada y el respaldo requiere una restauración aislada antes de publicar. Ver [procedimiento](PROCEDIMIENTO_RESPALDO_DESPLIEGUE_LUNA.md).


## Evidencia de actualización aislada · 30/12/2026

Astra verificó, según informó el usuario, la actualización incremental en Supabase aislado del commit `77a21ba`. Referencia privada `6b014ef6-0ccf-484f-ab5a-61459e7eb106.json`. No se repitió la batería ni se inspeccionó el JSON original en esta sesión. La certificación Windows del paquete firmado se registra por separado en el procedimiento de cierre.


## Controles de versión · 30/12/2026

Astra comunicó la aprobación dirigida de `f5a2d5d` con Luna real `xhigh`, recuperación de tarea, reversión de enseñanza, aislamiento y limpieza. Informe privado `8e19be06-9e32-4136-b6e0-56e99dcfc8b7.json`, no disponible para inspección directa aquí. Latencia total de un turno de 9.770 ms.

Se aprobaron cuatro ensayos del supervisor real con paquetes y trabajadores sintéticos, tres controles del plan de migración, un control del verificador SQL en PostgreSQL con esquema sintético y la regresión de protocolo del trabajador. Se verificaron 219 migraciones sin cambios y 32 nuevas respecto de la referencia fijada. El ensayo incremental en Supabase quedó bloqueado por falta de Docker. No se repitieron las baterías aprobadas ni se verificó aquí un instalador Windows firmado. Detalles y procedimiento en [guía de cierre](CIERRE_PRODUCCION_IA_UNIFICADA_LUNA.md).


## Consolidación Windows · 30/12/2026

Kevin informó para `0df9dce` 100/100 escenarios aislados, 251 migraciones verificadas, navegador y programador aprobados, sin fallos de limpieza y con Docker intacto. El informe local indicado es `65b48694-9ecb-42d6-8acb-fa3919cd646e.json`. No se pudo inspeccionar su contenido desde este entorno. Se conserva la evidencia previa informada de 23/23 respuestas reales de Luna y 41/41 pruebas de memoria offline, sin repetirlas.

Estas evidencias tienen alcances diferentes. La ejecución aislada no acredita por sí sola la composición integral de interfaz, servidor, Bridge y Luna. Las métricas de calidad, rendimiento y experiencia se deben contrastar con sus registros originales antes de pedir pruebas adicionales. Los requisitos restantes y el procedimiento de publicación y reversión están en [CIERRE_PRODUCCION_IA_UNIFICADA_LUNA.md](CIERRE_PRODUCCION_IA_UNIFICADA_LUNA.md). No se ejecutaron despliegues ni migraciones en entornos compartidos.

## Alcance

La referencia remota verificada el 28 de diciembre de 2026 es `9642728167cfaec08c5e5de7cf86a21d39dd6b6f`. El trabajo está en una copia aislada. No se accedió a la carpeta Windows original, al prototipo `64177b7`, a staging ni a producción. Los resultados SQL usan PostgreSQL WASM con datos sintéticos. Las pruebas del proveedor usan dobles.

## Controles históricos de revisiones anteriores

| Comando | Resultado |
| --- | --- |
| `npm run lint` | 0, TypeScript correcto |
| `npm test` | 289 archivos Vitest, 1.587 pruebas aprobadas; 10 pruebas SQL aisladas aprobadas |
| `npm run build` | 0, compilación correcta |
| `npm run check:no-secrets` | 0 |
| `npm run perf:check` | 0, presupuestos de 33 rutas |
| `npm --prefix tools/rivastock-ai-bridge run typecheck` | 0 |
| Pruebas del Bridge sin sockets | 248 aprobadas y 2 omitidas. Se excluyeron además cuatro casos mediante el filtro indicado abajo |
| `git -c core.whitespace=cr-at-eol diff --check` | 0 |

La suite completa del Bridge excedió el tiempo disponible de 180 segundos. El entorno rechaza sockets locales y los casos afectados pueden quedar esperando. La ejecución acotada usó `node --import tsx --test --test-skip-pattern='the real MCP stdio server|a bad local nonce|only same-turn successful|a cancelled turn never' test/*.test.ts test/*.test.mjs` desde `tools/rivastock-ai-bridge`. No se modificaron las pruebas para omitirlas. El empaquetado fue local y no constituye una actualización firmada. Deno, Docker, Supabase CLI y Windows no estuvieron disponibles. Las pruebas de navegador de extremo a extremo y el proveedor real siguen pendientes.

## Comparación de tiempos

El microbenchmark sintético de selección de contexto está en `docs/ai/benchmark-contexto-local.json`. Los valores son tiempos por muestra y no incluyen modelo, base remota ni despacho.

| Concurrencia configurada | Muestras | Mediana | p95 |
| --- | --- | --- | --- |
| 1 | 20 | 0,015 ms | 0,049 ms |
| 5 | 100 | 0,011 ms | 0,023 ms |
| 10 | 200 | 0,010 ms | 0,014 ms |
| 25 | 500 | 0,009 ms | 0,012 ms |

No hay comparación de latencia integral con la base. Estos valores no demuestran rendimiento del proveedor ni carga simultánea real.

## Decisiones y cobertura

| Etapa | Evidencia local | Pendiente |
| --- | --- | --- |
| U0 | Base GitHub contrastada, lectura de instrucciones y capacidades | Prototipo Windows y recorridos integrados |
| U1 | Permisos por versión, importación repetida, aislamiento y revocación en SQL | Skills, actualización completa e instalación desde cero en Supabase |
| U2 | Chat, borrador, edición, restauración y cola de simulación aislada | Luna real, varias propuestas por mensaje y prueba humana |
| U3 | Referencias de entregas aceptadas, búsqueda, presupuesto de bytes y compactación por posición con prueba SQL de 100 mensajes | Memoria entre visitas con olvido y presupuesto por tokens |
| U4 | Valoraciones persistentes y agrupación por tema | Regresión automática vinculada y agrupación semántica |
| U5 | Tiempos por etapa y microbenchmark | Comparación integral con base, carga y recuperación de cola |
| U6 | Perfiles internos de lectura, control por llamada y pausa | Creación conversacional, escritura confirmada y delegación |
| U7 | PDF, Word, imágenes, texto, dictado, borradores editables y automatizaciones con reloj controlado | Audio, video, generación de texto, prueba visual del lienzo y ejecución programada real |
| U8 | Controles generales en verde dentro del alcance indicado | Matriz completa de 100 escenarios, Windows, Deno, staging y modelo real |

Se conserva el SDK existente mientras no haya una comparación autorizada con App Server en el equipo del propietario. La documentación de [Codex como plataforma](https://developers.openai.com/blog/codex-as-a-platform) describe ambas opciones. La elección no demuestra equivalencia de rendimiento.

## Matriz de aceptación

Los grupos siguen la sección 5 del plan. Las pruebas unitarias y SQL cubren partes de estos recorridos. La aceptación integral continúa pendiente.

| Grupo | Evidencia local | Falta comprobar |
| --- | --- | --- |
| Enseñanza y versiones | `test-ai-source-grants`, `test-ai-legacy-import`, `test-ai-simulations` | Vencimiento y dos editores concurrentes en Supabase |
| Memoria y referencias | `conversationMemory.migration.test`, `context.test`, `unified-contracts.test` | Ediciones, olvido, reinicio y recuperación en otra PC |
| Catálogo y variantes | Pruebas SQL de búsqueda y contratos de presupuesto y modelo | Variantes reales, fotos faltantes y precio cambiado antes del envío |
| Conocimientos y búsqueda | Pruebas de permisos y recuperación | Selección semántica y métricas de falsos positivos |
| Privacidad y permisos | Pruebas SQL de dos negocios, lectura y revocación | Recorrido completo con roles en staging y almacenamiento privado |
| Agentes y acciones | `test-ai-internal-agents` | Pedidos, precios vencidos, confirmación y delegación |
| Cola y recuperación | Pruebas de Bridge, reservas y cancelación | Caída durante despacho y recuperación con proveedor real |
| Medios y marketing | `teachingAttachment.test` y `test-ai-marketing-drafts` | Audio, video y validación visual del PNG en navegador |
| Automatizaciones | `test-ai-automations` con reloj controlado | Ejecución programada real con pg_cron |

## Uso previsto de la interfaz local

En IA → Conocimientos → Enseñar, escribí o dictá la instrucción y revisá la propuesta. Desde Probar se compara con un catálogo ficticio antes de aprobar. En Lo aprendido se eligen los destinos autorizados y se puede revisar la importación de preguntas anteriores. Desde una sugerencia de la bandeja se puede valorar o corregir el ejemplo.

Para S20, la prueba usa productos ficticios y un presupuesto de $30.000. Al pedir más, la selección excluye los identificadores ya mostrados. Una respuesta del modelo real requiere verificar los productos que efectivamente menciona. Para una política compartida, asigná una versión aprobada a Atención y Ventas desde Lo aprendido.

En Agentes internos se configura un perfil de lectura y se activa para vincularlo a un chat interno. En Automatizaciones internas se guarda un borrador, se consulta la vista previa y se activa solo si el programador y los módulos están disponibles. Pausar detiene nuevos informes. En Marketing se puede elegir un producto, editar el texto, guardar y reabrir un borrador privado.

## Publicación posterior y reversión · nota histórica

No se ejecutó ninguna operación remota. Antes de promover se debe verificar la punta de main, resolver diferencias con otros cambios, ensayar instalación y actualización en una base descartable y verificar la matriz completa. Confirmar respaldo de base y Storage según AGENTS.md y comprobar su recuperación en un entorno aislado.

El Bridge de este árbol declara 2.4.5. La versión instalada en Windows sigue sin verificar. Con autorización expresa, preparar un paquete firmado, verificar compatibilidad del protocolo y desplegar esquema y funciones compatibles antes de habilitar un negocio piloto bajo revisión humana. Activar respuestas o automatizaciones requiere una decisión independiente.

Si hay cruces de datos o respuestas obsoletas, pausar Atención unificada y las automatizaciones afectadas. Reconciliar envíos inciertos antes de reintentar. Volver solo a una versión compatible que respete revocaciones. Conservar revisiones y auditoría y evitar restaurar una base sobre ventas nuevas.

## Validación adicional de compactación

`node --test scripts/test-ai-compaction.mjs` aprobó el escenario SQL de 100 mensajes, con rechazo de token obsoleto, aislamiento por negocio, reconstrucción tras edición y llegada tardía, y revocación. Dos pruebas del Bridge comprueban el lote acotado y la exclusión de contactos, precios y respuestas no enviadas. Typecheck del Bridge 2.4.4 correcto.

## Skills versionadas

`node --test scripts/test-ai-skills.mjs` verifica permisos, aislamiento, selección léxica y vectorial, revocación y cancelación de simulaciones. Tres pruebas del Bridge verifican la incorporación de pasos completos y el límite de contexto. Las pruebas de modelo real siguen pendientes.

## Acciones comerciales

`node --test scripts/test-ai-confirmed-commerce.mjs` aprobó la prueba SQL aislada con presupuesto y pedido, control de propietario, cambio de precio y confirmación repetida. Se verificó TypeScript con `npm run lint`. No se ejecutaron operaciones en entornos remotos.

## Delegación

`node --test scripts/test-ai-delegation.mjs` y las dos pruebas de `test/delegation.test.ts` del Bridge aprobaron. Se verificaron destinos explícitos, revocación, revisión y cancelación. El proveedor real aún requiere validación en un entorno autorizado.

## Memoria de clientes y controles generales

`node --test scripts/test-ai-customer-preferences.mjs` verifica captura explícita, aislamiento por cliente y negocio, edición, olvido, vencimiento y cancelación antes del despacho. La política está desactivada por defecto. No se probó con un canal externo.

`npm test` aprobó 289 archivos Vitest con 1587 pruebas y 15 pruebas Node. `npm run lint`, `npm run build`, `npm run check:no-secrets`, `npm run perf:check` y el typecheck del Bridge aprobaron en la copia local. Se usaron valores públicos ficticios de Supabase para la compilación.

## Evaluación de Codex app-server

La documentación oficial de [Codex como plataforma](https://developers.openai.com/blog/codex-as-a-platform) describe control de hilos, eventos y aprobaciones. En este entorno, Codex CLI 0.172.0-alpha.2 respondió a `initialize` por stdio con un directorio de configuración vacío. El SDK instalado en el Bridge usa la CLI mediante JSONL. Se conserva el adaptador SDK hasta medir continuidad, latencia y cancelación con el proveedor real en un entorno autorizado. No se consumió cuota de inferencia para esta evaluación.

## Archivos privados de enseñanza

`node --test scripts/test-ai-teaching-media.mjs` y las dos pruebas de `test/teaching-media.test.ts` aprobaron. La lectura real requiere Bridge compatible, modelos locales y decodificador instalados. La transcripción es parcial y debe revisarse. Falta probar audio y video reales en Windows y la limpieza con Storage en staging.

La suite del Bridge pasó con 256 pruebas y una omitida adicional, más cuatro pruebas excluidas por la restricción de sockets locales del entorno y la prueba de inferencia real excluida. Se corrigieron dos expectativas obsoletas del registro MCP. La nueva prueba de medios se ejecutó por separado.

## Revisión local posterior · 28 de diciembre

Se verificó `npm test` con 289 archivos Vitest, 1.587 pruebas y 18 pruebas Node aprobadas. La interfaz guiada de agentes agregó dos archivos y cuatro pruebas aprobadas en ejecución dirigida. La pasada general de la revisión final se registra al cierre de esta sección.

También aprobaron lint, compilación, control de secretos, presupuesto de 33 rutas y typecheck del Bridge. Los valores públicos de Supabase usados para compilar fueron ficticios. Las pruebas de regresión y agrupación ejecutaron SQL real sobre PGlite con datos sintéticos.

La suite completa del Bridge encontró cuatro casos MCP que no pueden abrir sockets Unix por `EPERM` y quedó esperando. El diagnóstico se detuvo a los 20 segundos. La ejecución independiente del resto aprobó 310 pruebas, con una prueba de inferencia real omitida por configuración. Se excluyeron explícitamente los cuatro casos afectados para esa ejecución parcial. El diagnóstico conserva las fallas originales.

La batería `test/unified-contracts.test.ts` y `test/unified-validation.test.ts` reúne 106 contratos deterministas, y `test/teaching-simulation.test.ts` agrega cinco. No equivale a los 100 recorridos integrados de la sección 5 del plan. Los casos de SQL, interfaz y proveedor real se deben reconciliar en una matriz integrada.

`node --import tsx test/benchmark-queue.ts` mide la cola con 1, 5, 10 y 25 conversaciones, cuatro turnos por conversación, un trabajo lento y un reintento por carga. El resultado se conserva en `docs/ai/benchmark-cola-local.json`. El proveedor tarda 8 ms simulados y no hay red. No permite inferir la latencia de Luna ni de Supabase.

La rama de GitHub se verificó mediante lectura de su referencia y comparación de árboles. `main` permaneció en `9642728167cfaec08c5e5de7cf86a21d39dd6b6f` al verificar. No se fusionó ni desplegó.

La comparación completa antes y después, pruebas con el modelo real, Deno, instalación Windows, staging y ensayos de actualización siguen pendientes.

## Repetición previa de correcciones

La migración 20261228225000 prepara pruebas relacionadas con las correcciones aprobadas. El worker reutiliza el simulador aislado con la propuesta candidata y verifica la expectativa previa antes de permitir su aprobación. La prueba SQL cubre espera, fallo, repetición, aprobación, cambios de versión y aislamiento. La salida del modelo en ese test es sintética. La revisión previa de Skills de atención y del modelo se documenta en la sección posterior.

La pasada general más reciente aprobó 291 archivos Vitest y 1.591 pruebas, además de 19 pruebas Node. La repetición SQL dirigida posterior confirmó que el presupuesto diario conserva el historial aunque se repita una revisión. El Bridge 2.4.12 ejecuta solo la rama candidata al repetir una regresión, con una prueba dirigida y typecheck aprobados.

La matriz de los 100 escenarios requeridos está en `docs/ai/MATRIZ_ACEPTACION_IA_UNIFICADA_LUNA.md`. Sus referencias señalan pruebas relacionadas y mantienen pendiente la validación integral. Se agregó una prueba SQL de propuestas independientes desde un mismo mensaje y una prueba del parser.

La capacidad de propuestas múltiples se anuncia en la reserva del servidor. Un Bridge compatible conserva el formato de una sola propuesta si el servidor anterior no anuncia esa capacidad. Las pruebas SQL y del parser verificaron ambos contratos.

## Revisión previa de Skills y modelo

La migración 20261228227000 conserva los cambios como propuestas aisladas. El dueño compara las respuestas y confirma una expectativa. El worker repite las correcciones aprobadas y la activación exige resultados válidos y la misma configuración de origen. La revisión de una Skill exige que al menos una pregunta cambie la selección. Se limita la cola a tres pruebas activas y a 40 simulaciones de cambios por negocio en 24 horas.

`node --test scripts/test-ai-change-preflight.mjs` ejecuta PostgreSQL WASM y verifica bloqueo sin evidencia, aislamiento, cambios obsoletos, reintentos y activación. El test del Bridge verifica que cada rama use su modelo y sus pasos. La salida de inferencia es sintética. Se requiere Bridge 2.4.13 y la función omni-worker compatible. La selección de Skills durante estas pruebas usa coincidencia léxica, sin vectores. Los cambios de código del generador y las Skills de destinos distintos de atención siguen sin revisión previa automática.

## Intento de navegador

Se intentaron 21 recorridos Playwright para escritorio y pantallas móviles. El lanzador `/usr/bin/chromium` termina en `/opt/codex/browsers/chromium/chromium`, que no existe en este entorno. Ninguna aserción de interfaz llegó a ejecutarse. Queda pendiente repetirlos en un entorno con navegador instalado.

## Retoma posterior · validación de importes por producto

El defecto reproducible era que la función reunía los precios visibles de todos los productos en un conjunto sin relación producto/importe. Así podía aceptar `Auricular S20 Rosa $25.900` aunque el Rosa costara $21.900 y el Azul $25.900.

La nueva prueba dirigida, `node --import tsx --test test/omnichannel.test.ts test/unified-contracts.test.ts` desde `tools/rivastock-ai-bridge`, aprobó 63/63 pruebas. Incluye importe intercambiado entre Rosa y Azul, precio sin producto, producto distinto, dos variantes ambiguas, precio oculto, formato decimal argentino y formato con separador de miles/decimal. Una llamada de `answerTurn` confirma que se descarta la respuesta generada con importes cruzados. Son pruebas funcionales locales del Bridge con generador simulado, no una conversación E2E con Luna.

El usuario reporta 119 pruebas dirigidas aprobadas por Astra en Windows y las cuatro pruebas MCP incluidas. No se cuenta ese total como resultado ejecutado por este entorno ni como 100 recorridos integrales de producto. La versión local del Bridge que incluye la corrección es 2.4.14, sin firma ni instalación verificada en Windows.

No se aplicaron migraciones en Supabase. El proyecto accesible `RivaStock_Staging_AI` está vacío en las tablas principales consultadas, tiene historial al 2026-11-22 y carece de una rama de desarrollo. Esta rama requiere 59 migraciones posteriores. La brecha incluye migraciones antiguas que programan tareas hacia el proyecto de producción, por lo cual no se deben aplicar en bloque al staging para intentar probar la rama. No se obtuvo un Postgres/Supabase aislado que parta del esquema actual y bloquee toda conexión saliente.

La repetición general en esta sesión aprobó 291 archivos Vitest y 1.591 pruebas, además de 20 pruebas Node. También pasaron lint, compilación, control de secretos, presupuesto de 33 rutas y typecheck del Bridge 2.4.14. La ejecución Bridge sin `mcp.test.ts` ni `mcp-codex.integration.test.ts` aprobó 313 pruebas y omitió una prueba específica de Windows. El intento de suite Bridge completa quedó esperando al iniciar las pruebas MCP con sockets locales y se interrumpió sin marcar esos casos como aprobados.

La integración directa de `CodexLocalProvider` con el MCP real en stdio se intentó con `RIVASTOCK_RUN_CODEX_MCP_INTEGRATION=1`, una herramienta que respondía con fixture y el modelo `gpt-6-luna`. El proveedor terminó con `Codex no pudo generar texto`; el adaptador oculta el error interno y no permite atribuirlo a credenciales, modelo o conectividad. Se cuenta como intento fallido, no como prueba real aprobada. Astra reporta 119 pruebas dirigidas aprobadas en Windows, incluidas cuatro MCP, pero este entorno no recibió sus artefactos de ejecución.

El cambio de `hasSupportedPrices` agregó pruebas locales para asignar importes a nombres exactos, rechazar precios cruzados entre variantes y comprobar la salida de `answerTurn`. Las 63 pruebas dirigidas pasaron. Esto valida la regresión del Bridge con una generación simulada, no sustituye las 100 interacciones de aceptación.

Los 100 escenarios de `MATRIZ_ACEPTACION_IA_UNIFICADA_LUNA.md` siguen marcados pendientes de forma integral. No se convierten pruebas unitarias, SQL WASM, fixtures de UI ni los 119 casos reportados en aceptación funcional E2E.

## Validación nueva · informe Windows y asociación de precios

El informe Windows adjunto (`VALIDACION_WINDOWS_f6f81ce.md`) reporta 126 pruebas dirigidas aprobadas en Astra/Windows y encuentra siete casos P1–P7 en los que `hasSupportedPrices` podía admitir precios asociados al producto o variante equivocados, sin evidencia pública o con formatos distintos. El informe es evidencia externa aportada por el usuario. No se ejecutó Windows en esta máquina. Las siete entradas P1–P7 se reprodujeron localmente con fixtures y se agregó P8 como control negativo, P9 como control positivo de precio compartido y P10 como control positivo de prefijos ARS.

`node --import tsx --test test/omnichannel.test.ts test/unified-contracts.test.ts` pasó 78/78. Las diez regresiones Windows P1–P10 validan ambos niveles: `hasSupportedPrices` y la salida pública de `answerTurn`. Una regresión adicional verifica el alias corto con contexto conversacional acotado. También pasaron `npm run typecheck` en el Bridge y su batería restante, sin los archivos `mcp.test.ts` y `mcp-codex.integration.test.ts`: 328 pruebas aprobadas y una omitida por plataforma. La ejecución integral del Bridge permaneció esperando al iniciar los casos con sockets locales y fue interrumpida; esos casos no se cuentan aprobados localmente.

En RivaStock, `npm run lint` pasó. `npm test` pasó 291/291 archivos Vitest y 1.591/1.591 pruebas, más 20/20 pruebas Node. Para evitar cualquier acceso remoto, Vitest/compilación usaron `https://example.supabase.co` y `sb_publishable_test`, solo como valores públicos de prueba. `npm run build`, `npm run check:no-secrets` y `npm run perf:check` pasaron, con presupuestos de 33 rutas. La compilación generó el paquete local del Bridge 2.4.15, sin firma, instalación o despliegue. `npm audit` del repositorio y `npm --prefix tools/rivastock-ai-bridge audit` encontraron cero vulnerabilidades al cierre de la validación.

El parser ahora reconoce prefijos `ARS`, “30 mil pesos” y precios sin símbolo precedidos por “cuesta”, “sale” o “precio”. Los marcadores de moneda malformados se rechazan en lugar de pasar sin validación. La actualización elevó DOMPurify a 3.5.2, Vite/React Router y transitorias a versiones corregidas, `node-html-parser` del Bridge a 9.0.25 y `ws` a 8.23.4. Para no subir `jsdom` a 31, que exige Node 22.22.2 o posterior, el árbol de pruebas usa `parse5` 8.1.1 mediante override compatible con el runtime declarado. La batería completa pasó con esa combinación. También comprueba cada producto nombrado para un importe compartido y contextualiza alias como “el azul” con la consulta de recuperación acotada, solo si el turno efectivamente menciona el alias. Los precios nulos, productos desconocidos y variantes ausentes fallan cerrado. Se verificó en código que `runOmnichannelLoop` llama `complete` solo con una respuesta aceptada y `fail` cuando la validación devuelve `null`; no se conectó un canal ni se enviaron mensajes.

El total de 126 pruebas reportado por Windows no es un E2E de RivaStock. La integración con Luna real no se aprobó: el intento anterior de `CodexLocalProvider` con `gpt-6-luna` devolvió el error genérico de generación. El navegador Playwright no puede iniciar porque falta el binario Chromium en esta máquina. Supabase descartable compatible, ejecución Windows local y barrera de salida de red para instalación siguen pendientes. Los 100 escenarios de aceptación integral continúan pendientes, aunque tengan pruebas unitarias, SQL WASM o fixtures relacionados. No se tocó `main`, staging compartido ni producción.

Se intentó `npm run test:supabase-s3`. `npx` encontró/descargó el ejecutable Deno, pero la primera importación de `https://deno.land/std@0.224.0/assert/mod.ts` terminó en `Connection refused`. La prueba no llegó a ejecutar aserciones y no contactó Supabase. Los tests SQL de PostgreSQL WASM incluidos en la suite del repositorio sí pasaron. Las auditorías finales del repositorio y el Bridge reportaron cero vulnerabilidades.

## 2026-12-29 · Catálogo por identificador

El informe adjunto de Astra sobre `591de3a` describe 13 discrepancias adicionales y 25 casos de regresión de precio. Su evidencia Windows procede del informe recibido. Se integró la corrección y se añadieron pruebas del protocolo por identificador y del ciclo del worker.

`node --import tsx --test test/price-claims.test.ts test/price-flow.test.ts` aprobó 33/33 desde el Bridge. El flujo local verifica que una referencia correcta llega a `complete` y una referencia de variante cruzada llega a `fail`. Usa transporte e inferencia de prueba. `node --test scripts/test-ai-catalog-price-identity.mjs` aprobó con PostgreSQL WASM. Verifica aislamiento por negocio, nombres ambiguos, precio oculto, cambios de precio, variante, stock y visibilidad, revalidación de la ruta rápida y cancelación del despacho vencido.

La suite general pasó 291 archivos y 1.591 pruebas Vitest, más 21 pruebas Node. La batería Bridge sin `mcp.test.ts` ni `mcp-codex.integration.test.ts` aprobó 345 pruebas y omitió una por plataforma. Pasó el typecheck del Bridge 2.4.16. La migración se ejecutó contra un esquema de prueba reducido, sin una instalación completa de Supabase.

La comprobación de catálogo se hace dentro de la transacción de reserva. El envío externo puede ocurrir después de un cambio posterior a esa reserva. El ensayo de concurrencia real y actualización coordinada sigue pendiente. Ninguna prueba anterior acredita una conversación con Luna, Windows o un canal real. Los 100 escenarios integrales siguen pendientes.

## 2026-12-29 · Skills por destino

La prueba SQL `scripts/test-ai-change-preflight.mjs` ejecuta la migración nueva con PostgreSQL WASM y la consulta real de selección de Skills. El tipo vectorial y su distancia se sustituyen en el entorno de prueba. Verifica permiso por destino, separación de Atención y Ventas, rechazo de un protocolo anterior, invalidación por revocación y repetición de una expectativa aprobada antes de aplicar. La inferencia de las comparaciones se reemplaza por resultados de prueba.

`src/components/knowledge/DocumentSkillAccess.test.tsx` comprueba que retirar una Skill de Ventas abre la revisión sin guardar directamente. `test/teaching-simulation.test.ts` verifica que el prompt de comparación identifica el destino y separa los procedimientos de ambas ramas. La prueba no ejecuta herramientas ni usa Luna.

La suite general local pasó 292 archivos y 1.592 pruebas Vitest, además de 21 pruebas Node. El Bridge 2.4.17 pasó typecheck y 362 pruebas, con una omitida por plataforma, excluyendo los dos archivos MCP de sockets. Pasaron lint, compilación, revisión de secretos y presupuesto de 33 rutas. Los valores de Supabase usados para compilar fueron ficticios. Se añadió ejecución de CI en la rama de trabajo para Windows y Linux. Su resultado requiere verificación en GitHub.

La prueba de selector usa un sustituto para la distancia vectorial. Quedan pendientes la calidad semántica real, la ejecución de agentes con herramientas, Luna real y los 100 escenarios integrales. No se modificaron main, staging compartido ni producción.

## 2026-12-29 · CI y evaluación de Luna

El [workflow 26](https://github.com/Rivas2302/RivaStock/actions/runs/52503949006) sobre `16a67a5aac9e557ebf56bd976cc2405904a73272` terminó con éxito. La aplicación pasó en Linux. El Bridge pasó typecheck y pruebas en Windows y Linux. Windows registró 370 pruebas aprobadas y una omitida, más la prueba del actualizador heredado.

Se agregaron 24 casos semánticos y una rúbrica heurística por hechos y decisiones. La prueba unitaria de la rúbrica y la batería de 120 regresiones del generador pasaron. La ejecución real acotada a un caso con `gpt-6-luna` y `xhigh` devolvió un error de generación. El SDK directo también falló sin una categoría identificable. El resultado se conserva en `semantic-eval-luna-20261229.json`. La prueba no acredita calidad semántica ni aceptación integral.

La nueva ejecución de CI agrega la aplicación Windows. La validación de instalación y actualización en una PC, Supabase descartable, herramientas reales y los 100 escenarios integrales continúa pendiente.

## 2026-12-29 · Aplicación Windows

En el [workflow 27](https://github.com/Rivas2302/RivaStock/actions/runs/52505154008), commit `02fbc94`, pasaron los cuatro jobs de aplicación y Bridge en Windows y Linux. En ambos sistemas la aplicación aprobó 292 archivos, 1.592 pruebas Vitest y 21 Node. El Bridge Windows aprobó 371 pruebas y omitió una, más la prueba del actualizador heredado. Linux aprobó 370 y omitió dos.

`npm run test:e2e:ai-unified -- --list` encontró 41 pruebas. El intento local de dos casos no llegó a las aserciones por falta del ejecutable Chromium. Se agregó un job de navegador para Windows y Linux. Usa Chromium con emulación de tamaño y tema, una interfaz real con API interceptada y datos de prueba. No acredita servicios reales ni instalación interactiva.

## 2026-12-29 · Sesión de navegador

En el [workflow 28](https://github.com/Rivas2302/RivaStock/actions/runs/52506454827) fallaron los jobs de navegador. En Linux se registraron 20 pruebas aprobadas, 13 fallidas y 8 omitidas. La sesión sintética no tenía `password_set` ni nombre de perfil, por lo que activaba la redirección obligatoria de primer ingreso. Se corrigió el fixture y se habilitaron respuestas CORS explícitas. La nueva ejecución queda pendiente de verificación.

## 2026-12-29 · Regresión de instalación y catálogo

En el [workflow 29](https://github.com/Rivas2302/RivaStock/actions/runs/52507779763), Linux registró 30 pruebas de navegador aprobadas, 8 omitidas y 3 fallidas. Windows también registró tres fallos por el aviso de instalación superpuesto en iPhone. Las trazas mostraron que el aviso interceptaba los clics. Se corrigió la interfaz y se agregó una prueba específica para el espacio de IA.

Las 34 pruebas dirigidas de precios pasaron en el Bridge 2.4.18. La suite local sin los dos archivos MCP aprobó 364 pruebas y omitió una. Typecheck del Bridge y lint de la aplicación aprobados. La nueva salida usa nombre y precio obtenidos juntos por ID. La prueba de flujo usa transporte e inferencia de prueba. La validación completa en CI queda pendiente para esta revisión.

## 2026-12-29 · Navegador verificado y preguntas heredadas

Los jobs de navegador del [workflow 30](https://github.com/Rivas2302/RivaStock/actions/runs/52508863318), commit `ebd7d4f`, aprobaron 34 pruebas cada uno en Windows y Linux. Usaron Chromium, emulación de dispositivos y API interceptada con datos sintéticos. No verifican un iPhone físico ni servicios externos.

La prueba `src/lib/omnichannel/conversationMemory.migration.test.mjs` ejecutó la migración de protección de preguntas heredadas en PostgreSQL WASM. Comprueba que una respuesta antigua deja de aparecer en el buscador unificado y sigue disponible en el modo anterior. Pasó localmente. Falta repetir CI con esta migración.

## 2026-12-29 · Medición de cola y bloqueo de Luna

Los seis jobs del [workflow 30](https://github.com/Rivas2302/RivaStock/actions/runs/52508863318) finalizaron con éxito en `ebd7d4f`. El workflow 31 valida la protección de preguntas heredadas.

El Bridge 2.4.19 pasó typecheck y 36 pruebas dirigidas de precios y tiempos. La prueba de flujo comprueba que los registros incluyen cola, proveedor, modelo y tamaño, sin texto del catálogo. Los archivos `benchmark-cola-local-20261229.json` y `benchmark-contexto-local-20261229.json` contienen mediciones sintéticas locales. La carga de 25 conversaciones usa un proveedor simulado de 8 ms y no mide red, Supabase ni Luna.

Un nuevo intento directo con `gpt-6-luna` y esfuerzo `xhigh`, usando un directorio temporal, falló antes de la inferencia. El aislamiento del entorno impidió crear un socket NETLINK_ROUTE. No se recibió respuesta ni se calculó una tasa semántica. No se deshabilitó el aislamiento.

## 2026-12-29 · Fixture financiero y enseñanza en navegador

Los workflows 31 y 32 fallaron en la suite financiera al intentar aplicar una migración cuyo esquema de IA se omite en esa prueba aislada. Se añadió la nueva migración a las exclusiones explícitas de ese fixture. La protección sigue ejecutándose en la prueba PostgreSQL de conversación. Las 18 pruebas financieras dirigidas pasaron localmente.

Se agregaron recorridos de navegador para editar y aprobar una enseñanza, descartar y corregir propuestas, y recuperar un borrador sin crear una regla al consultar. Usan el componente real con RPC interceptada y datos de prueba. La nueva ejecución en CI queda pendiente.

## 2026-12-29 · Confirmación de acciones en interfaz

El [workflow 33](https://github.com/Rivas2302/RivaStock/actions/runs/52510866492) aprobó aplicación, Bridge y navegador en Windows y Linux. Chromium aprobó 40 pruebas por sistema. La revisión posterior añade dos pruebas de componente para vencimiento y error doble, y doce recorridos Playwright de confirmación en escritorio y móvil. Los recorridos usan la tarjeta real y respuestas de API interceptadas. La ejecución de esta revisión en GitHub sigue pendiente.

## 2026-12-29 · Capacidad del trabajador

El análisis de adjuntos entrantes y las tareas de fondo pasan por la misma cola limitada. La prueba `worker-capacity.test.ts` verifica el límite en el ciclo real del trabajador con un analizador sustituido. Las 52 pruebas dirigidas y el typecheck pasaron localmente. La revisión 2.4.20 requiere repetir la CI y actualizar el Bridge en una instalación de prueba futura.

## 2026-12-29 · Variantes de nombre idéntico

Se probaron variantes con el mismo nombre y distintos precios, referencias malformadas, etiquetas con importes y respuestas rápidas con precio oculto. Las 41 pruebas dirigidas pasaron. Las referencias se resuelven y validan por ID, incluyendo en la respuesta rápida. La CI de esta revisión sigue pendiente.

## 2026-12-29 · Lectura de resúmenes

La prueba de compactación verifica que correos, teléfonos, precios y credenciales identificables no pasen desde un resumen almacenado a los prompts de respuesta o compactación. También verifica el filtrado de la salida. El filtro usa patrones y no garantiza detectar toda información sensible. Las pruebas dirigidas y el typecheck pasaron localmente. CI pendiente para esta revisión.

## 2026-12-29 · Recuperación de automatizaciones

El [workflow 36](https://github.com/Rivas2302/RivaStock/actions/runs/52512979236) aprobó aplicación, Bridge y navegador en Windows y Linux. El nuevo SQL de recuperación pasó `node --test scripts/test-ai-automations.mjs` con PostgreSQL WASM y reloj explícito. Incluye una semana omitida, dos transiciones de horario y la prohibición de recuperar una ocurrencia anterior a la activación. La prueba financiera aislada aprobó sus 18 casos. La ejecución con pg_cron en un servicio aislado sigue pendiente.

## 2026-12-29 · Revocación de Ventas

La prueba SQL de automatizaciones cubre la denegación de una vista previa y de un informe programado después de revocar Ventas. Tras restaurar el permiso, se genera un solo informe. La prueba financiera aislada aprobó 18 casos.

## 2026-12-29 · Interfaz y SQL comercial

La prueba SQL comercial pasó localmente después de extraer su base desechable compartida. Playwright descubre los nuevos recorridos en escritorio y móvil. Su ejecución requiere Chromium en CI. La base usa PostgreSQL WASM con dependencias mínimas, sin Supabase ni envíos externos.

## 2026-12-29 · Límites de herramientas

Las pruebas de presupuesto comprueban límite total, concurrencia, liberación idempotente y vencimiento. La batería dirigida aprobó 53 pruebas y el typecheck. Las pruebas MCP con sockets requieren la CI de Windows y Linux en este entorno.

## 2026-12-29 · Vencimiento de enseñanzas

`node --test scripts/test-ai-teaching-expiration.mjs` aprobó con PostgreSQL WASM. Comprueba permisos por propietario, fecha futura, aprobación repetida, exclusión inmediata de reglas, rechazo de resultados tardíos, cancelación de envíos pendientes y limpieza repetible. El fixture usa funciones auxiliares mínimas y disparadores reales de invalidación. No sustituye una migración completa en Supabase.

La prueba de componente verifica la conversión horaria y la llamada RPC. Las 18 pruebas financieras aisladas también aprobaron. `npm run lint` aprobó. Se añadió un recorrido Playwright con API interceptada para aprobar con vencimiento. Queda pendiente su CI y verificar pg_cron en una instancia aislada.

## 2026-12-29 · Evidencia de entrega

Las 11 pruebas dirigidas de `src/lib/omnichannel/deliveryEvidence.test.ts` aprobaron junto con lint. Incluyen errores de red, 409, 429, 503, rechazo, confirmación incompleta y conciliación ambigua. La imagen de catálogo requiere coincidencia de URL. Las pruebas no contactan al proveedor.

El workflow 42 aprobó el navegador Linux y ambos trabajadores. En Windows falló la carga inicial de un recorrido de enseñanza. La configuración posterior precarga los fixtures y deshabilita HMR para la batería. Queda pendiente repetir CI.

## 2026-12-29 · Búsqueda y fotos

La prueba de conversación con PostgreSQL WASM y las 18 pruebas financieras aisladas aprobaron. Se verificaron la corrección de una palabra, la ambigüedad, los modelos alfanuméricos y las fotos faltantes o privadas. La búsqueda alternativa omite catálogos que superan 5.000 productos elegibles. La validación con Luna y un canal real sigue pendiente.

## 2026-12-29 · Conflictos y cambio de cuenta

Las pruebas dirigidas de políticas y precios aprobaron 39 casos y el typecheck del Bridge. La respuesta de conflicto se produce antes de llamar al modelo cuando se detectan plazos explícitos incompatibles. La prueba de sesión aprobó cuatro casos y el lint de la aplicación. El proveedor de autenticación se sustituyó en estas pruebas.

## 2026-12-29 · Ciclo del trabajador y SQL

`npm run test:ai-worker-postgres` aprobó el flujo del trabajador con PostgreSQL WASM, las funciones reales de identidad de catálogo y sus disparadores. Usa transporte e inferencia de prueba y un esquema mínimo. Verifica un precio correcto, el rechazo de una referencia cruzada y la invalidación de un precio modificado antes del despacho.

La batería ampliada de regresiones del generador aprobó 137 pruebas locales. La CI de esta revisión queda pendiente. El ensayo no acredita Luna, Supabase alojado ni Zernio.

El evaluador semántico distingue respuestas del proveedor y controles deterministas. Solo las primeras entran en el porcentaje del modelo. Si ninguna llega al proveedor, la evaluación termina con error. Se probó esta separación sin llamar a Luna.

## 2026-12-29 · Lectura de enseñanzas durante una suspensión

La prueba PostgreSQL WASM comprueba que consultar enseñanzas vencidas desde una cuenta suspendida no intenta escribir. La lista muestra la enseñanza como reemplazada y las reglas efectivas ya la excluyen. El trabajador de servicio puede persistir la limpieza. El disparador de prueba sigue rechazando escrituras autenticadas durante la suspensión.

## 2026-12-29 · Contadores de inferencia

Bridge 2.4.25 registra los contadores de tokens informados por el SDK cuando están disponibles. Se omiten datos adicionales y valores inválidos. Si el proveedor no entrega contadores, el registro no incluye ese campo. Las pruebas dirigidas verifican el filtrado y la propagación al registro del trabajador con un proveedor sustituido. La medición con Luna real sigue pendiente.

## 2026-12-29 · Recopilación de evidencia de componentes

El ejecutor de evidencia completó 37 suites con 242 pruebas y una medición de cola sintética. Cinco rutas de navegador o configuración requieren la ejecución Playwright específica de CI. El informe de 100 escenarios está en `aceptacion-evidencia-componentes-20261229.json`. Cada referencia conserva el resultado de su suite. La ejecución no acredita aceptación integral ni usa servicios reales.

El lint y las dos pruebas del recopilador aprobaron localmente. Se aisló el entorno de las suites con credenciales de prueba y un directorio de usuario temporal.

## 2026-12-29 · Configuración aislada de pruebas

La suite general sin variables locales fallaba al crear el cliente de Supabase. La configuración de Vitest ahora usa una URL y clave sintéticas. Una prueba comprueba esos valores incluso si el entorno contiene valores inválidos. La ejecución completa sin variables externas aprobó 293 archivos y 1.608 pruebas Vitest, más 24 pruebas Node. La nueva prueba de configuración también aprobó por separado.

El [workflow 48](https://github.com/Rivas2302/RivaStock/actions/runs/52521101565) aprobó los seis trabajos de Windows y Linux para la revisión de contadores del proveedor. Los recorridos de navegador usan servicios interceptados.

La CI incluye una ejecución acotada del recopilador con referencias de Bridge, interfaz, memoria, cola y PostgreSQL. La ejecución local de esa selección aprobó. La batería completa del recopilador se ejecuta por separado.

## 2026-12-29 · Parche de Astra y validación de Luna

El parche recibido aplicó sin conflictos sobre `ea58db7`. Antes de los ajustes adicionales, `answerTurn.ts` y `semantic-output.test.ts` coincidieron con los SHA-256 del informe de Astra. Las 44 pruebas originales y los seis casos de `worker-probe` aprobaron. Se incorporaron los recorridos como pruebas permanentes y se añadieron regresiones para cantidades expresadas sin la palabra stock.

El typecheck del Bridge y 204 regresiones dirigidas aprobaron. La suite local admitida aprobó 442 pruebas y omitió una. Se excluyeron `mcp.test.ts` y `mcp-codex.integration.test.ts` tras bloquearse la ejecución completa en este entorno. La CI en Windows y Linux verifica la suite completa por separado.

El preflight real terminó con código 2, `bridge_home_missing`, cero respuestas del modelo y 24 casos planificados. No existe el directorio autorizado del Bridge en esta máquina Linux. La resolución DNS de `api.openai.com` y `chatgpt.com` devolvió `EAI_AGAIN`. No se midieron inteligencia, latencia real ni tokens reales. Ver `semantic-eval-luna-20261229-preflight.json`.

Para ejecutar desde Windows, usar `tools/rivastock-ai-bridge/windows/validate-luna.ps1` en una copia aislada con la sesión del Bridge autorizada. La guía del evaluador explica los informes privados y la revisión humana. La opción `-IncludeMemory` ejecuta además la evaluación de memoria con embeddings locales, sin descargar modelos. Requiere la caché local preparada. La persistencia y los 100 escenarios integrales siguen pendientes del entorno aislado autorizado.

El recopilador completo posterior al parche aprobó 40 suites con 305 pruebas, midió la cola sintética y registró cinco rutas de navegador o configuración no ejecutadas por ese comando. Ver `aceptacion-evidencia-astra-20261229.json`. La evidencia conserva el árbol evaluado y los hashes de cada archivo de prueba. No acredita los 100 escenarios de extremo a extremo.

## 2026-12-29 · Parche del diagnóstico 34e6abc

- Se leyó el informe completo y el parche aplicó sin conflictos sobre la revisión de trabajo. La copia del informe se conserva en `DIAGNOSTICO_LUNA_34e6abc.md`.
- `catalog-sdk-output.test.ts` aprobó cinco pruebas. Comprueba texto directo y objeto heredado, instrucciones por proveedor, rechazo de formatos e importes inválidos, mínimos mayoristas y presupuesto explícito. Las 204 regresiones anteriores también aprobaron.
- `npm run typecheck` del Bridge y `npm run lint` de la aplicación aprobaron.
- La ejecución completa local del Bridge se bloqueó en pruebas MCP que requieren sockets. Excluyéndolas, aprobaron 447 pruebas y una quedó omitida. La CI de Windows y Linux debe verificar la suite completa.
- El preflight real terminó con código 2 y `bridge_home_missing`. Se evaluaron cero respuestas nuevas. No hay mediciones nuevas de latencia, tokens ni calidad. Ver `semantic-eval-luna-34e6abc-preflight.json`.
- El resultado de 23 de 23 del informe de Astra corresponde al reprocesamiento de respuestas anteriores con transporte simulado. La generación nueva, la revisión humana de foto, entrega, color y presupuesto y la validación de memoria persistente requieren el entorno autorizado. Los 100 escenarios siguen pendientes de aceptación integral.

El [workflow 52573379395](https://github.com/Rivas2302/RivaStock/actions/runs/52573379395) aprobó los seis trabajos de aplicación, Bridge y navegador en Windows y Linux para `e6626a9`. Las pruebas de navegador usan servicios interceptados. Esta CI no ejecutó Luna real ni Supabase aislado.

## 2026-12-29 · Atención V3

Astra informó 5/5 respuestas nuevas del proveedor en Windows sobre un candidato basado en `e6626a9`. Mediana 9,421 s y promedio informado 8,72 s. Se informaron 67.960 tokens de entrada, 35.712 en caché y 804 de salida. Son tiempos del proveedor, sin espera ni entrega. La evaluación V2 anterior informó 21/23 respuestas del modelo aprobadas y 1/1 control determinista. Se conservan separados ambos resultados.

El archivo `semantic-eval-luna-63d8533-windows-dirigido.json` contiene las cinco respuestas sintéticas aportadas y la huella del conjunto. `luna-reported-evidence.test.ts` verifica la huella, la rúbrica y el procesamiento local de esas respuestas. No llama al proveedor. Las regresiones cubren la formulación «Por mayor, el mínimo es de cinco unidades», reglas cambiadas, filtrado de stock y contexto de foto.

Las pruebas PostgreSQL WASM cubren búsqueda de la variante ofrecida, selección de un ID, aislamiento por negocio, precio cambiado, ausencia de foto y permiso desactivado. El transporte externo se sustituye. Falta verificar entrega de imágenes y generación nueva con Luna y servicios aislados. El preflight local terminó con código 2 y `bridge_home_missing`, sin respuestas nuevas. Para Windows se mantiene `tools/rivastock-ai-bridge/windows/validate-luna.ps1 -IncludeMemory` desde una copia aislada autorizada.

La aceptación integral permanece pendiente. No se modificaron servicios remotos.

La primera CI de esta revisión detectó que Git convirtió LF a CRLF en Windows y cambió la huella del conjunto semántico. El cálculo ahora normaliza CRLF a LF y conserva el resto del contenido. La regresión verifica ambos formatos y detecta cambios reales. También se rechazan ofertas con varias preguntas antes de interpretar una aceptación de foto.

El recopilador sobre el árbol `0c98a8af2dcab6a416b37399e43cd3a511cb50a5` registró 42 suites aprobadas con 318 pruebas, una medición sintética y cinco rutas reservadas para navegador o configuración. El informe `aceptacion-evidencia-atencion-v3-20261229.json` relaciona la evidencia con los 100 escenarios. Ninguno quedó acreditado integralmente por ese comando.

El [workflow 52581111234](https://github.com/Rivas2302/RivaStock/actions/runs/52581111234) aprobó los seis trabajos de aplicación, Bridge y navegador en Windows y Linux para `aa43e06`. El navegador usa datos y servicios interceptados. No se ejecutó Luna real ni Supabase remoto en esa CI.

## 2026-12-30 · Validación dirigida del cierre

Astra verificó los informes de Windows. El conjunto semántico aprobó 24/24, con 23 respuestas de Luna xhigh y un control determinista. Hay 23 muestras de latencia y tokens, con cero fallos críticos, respuestas vacías o errores del proveedor. Los 100 recorridos aislados corresponden al árbol de `0df9dce`. Los valores individuales de los informes no estuvieron disponibles en esta sesión.

El resumen `scripts/ai-closure-metrics.mjs` consume informes existentes y excluye respuestas y preguntas de su salida. La comparación requiere casos, modelo y esfuerzo coincidentes, además de revisión del entorno. La ejecución `--run --closure` reutiliza el aislamiento existente y omite las baterías aprobadas. Aquí terminó bloqueada antes de iniciar servicios por ausencia de Docker. La auditoría de 251 migraciones no equivale a su aplicación en esta sesión.

Se ejecutaron las pruebas de `scripts/test-ai-closure.mjs` y la regresión del lanzador aislado. La prueba de socket fue omitida por la restricción local de creación de sockets. La ejecución dirigida con Luna, la reversión operativa de versiones y las métricas de carga siguen pendientes. El procedimiento está en [la guía de cierre](CIERRE_PRODUCCION_IA_UNIFICADA_LUNA.md).
