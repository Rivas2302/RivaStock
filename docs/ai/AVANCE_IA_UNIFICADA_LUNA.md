# Continuidad de IA unificada

## 2026-12-28 · U0 a U8 · revisión local parcial

Base remota comprobada al inicio y al cierre `9642728167cfaec08c5e5de7cf86a21d39dd6b6f`. Copia aislada `/workspace/scratch/32b574fe2d4f/RivaStock`, rama `work/ia-unificada-luna-20261228`. El commit provisional `fe458da` registra el diagnóstico inicial. El plan adjunto se conserva en `docs/ai/PLAN_EJECUCION_IA_UNIFICADA_LUNA.md`. La carpeta Windows original y el prototipo `64177b7` no están montados. No se modificó el repositorio remoto ni se desplegó o activó nada.

| Entrega | Estado | Trabajo y pendientes |
| --- | --- | --- |
| U0 | Parcial | Base remota y trabajo existente revisados, árbol aislado y línea de pruebas. Falta comparación directa con el prototipo y recorrido completo con dos negocios en un entorno integrado. |
| U1 | Parcial | Versiones, permisos por destino, revocación, importación idempotente de FAQ y activación optativa por negocio. Skills por versión y destino con selección por frase o vector; falta migración integral de Skills heredadas y todos los tipos de enseñanza. |
| U2 | Parcial | Chat de enseñanza, borradores persistentes, edición, restauración y simulación aislada con el mismo servicio de respuesta. Falta validación con Luna real y propuestas múltiples por mensaje. |
| U3 | Parcial | Referencias a productos entregados, presupuesto en bytes y compactación por posición con invalidación de ediciones, llegadas tardías y revocaciones. Falta memoria entre visitas con olvido y presupuesto por tokens. |
| U4 | Parcial | Valoraciones, agrupación por tema, pausa y silencio reversible. Faltan agrupación semántica y regresiones automáticas vinculadas a cada corrección. |
| U5 | Parcial | Medición de etapas y microbenchmark de selección local. Falta comparación de carga completa con la base y proveedor, recuperación integrada y medición de transferencia. |
| U6 | Parcial | Perfiles internos con herramientas de lectura autorizadas y vínculo a chats. Faltan creación conversacional, acciones de escritura con confirmación y delegación. |
| U7 | Parcial | Extracción local de documentos e imágenes, dictado del navegador, borradores privados de marketing y automatizaciones internas. Faltan audio y video, texto comercial generado y prueba real del programador. |
| U8 | Parcial | Lint, compilación, controles generales, pruebas SQL aisladas y contratos del Bridge. Faltan los 100 escenarios mínimos completos, pruebas de Windows, Deno, staging y modelo real. |

## Cambios propios

Se reutilizan Conocimientos, el chat de enseñanza, la bandeja y las herramientas internas. Las migraciones aditivas `20261228210000` a `20261228218000` agregan permisos por versión, referencias, valoración, importación, simulación, agentes internos, automatizaciones y borradores de marketing. La entrada anterior de Atención se conserva para negocios sin activación explícita. Los borradores de enseñanza se guardan por propietario y contexto con control de revisión. El Bridge declara 2.4.5 y el paquete local de desarrollo carece de firma de actualización.

Las pruebas SQL usan PostgreSQL WASM y datos ficticios. La simulación no despacha mensajes. El microbenchmark mide selección de contexto, sin red ni modelo. La validación completa y las limitaciones están en `docs/ai/VALIDACION_IA_UNIFICADA_LUNA.md` y `docs/ai/benchmark-contexto-local.json`.

## Límites y reversión

El usuario autorizó guardar la rama independiente en GitHub. No se accedió a staging, producción ni al Bridge del propietario. Antes de promover hacen falta pruebas de instalación y actualización completas, respaldo verificado de base y Storage según AGENTS.md y comprobación del Bridge real. Ante filtraciones o respuestas obsoletas, pausar Atención unificada y automatizaciones afectadas, reconciliar entregas ambiguas y volver solo a una versión compatible que respete las revocaciones. Conservar revisiones y auditoría. Nunca restaurar una base encima de ventas nuevas.

## Próxima tarea exacta

Extender la memoria por posición con preferencias entre visitas, olvido y pruebas de reinicio. Después vincular correcciones a regresiones ejecutables, implementar propuestas de pedidos con confirmación y delegación restringida, y completar medios y automatizaciones. Repetir la matriz de 100 escenarios y los controles generales. Para la validación integrada se requiere acceso autorizado a un entorno descartable con Luna y al Bridge Windows de prueba.

## Continuidad de la rama

La creación de la rama conservó el árbol Git exacto `25b26dac3ed21d4c44d6c727726107355f89984a` del commit local `61988a0`. GitHub generó `ab81bdf` con el mismo árbol y base main verificada. La compactación se prueba con 100 mensajes sintéticos, ediciones, llegadas tardías, revocación y escrituras obsoletas. El modelo real y el despliegue siguen pendientes.

Las Skills usan versiones publicadas e indexadas, permisos existentes y lectura paginada para agentes internos. La selección combina frases completas y similitud vectorial. Las simulaciones fijan una copia de las versiones aplicables. Falta comparar calidad semántica con modelos reales. La compactación se guardó en la rama en el commit remoto `20dc981`.

## Avance posterior · acciones comerciales

La rama remota independiente es `feat/ia-unificada-luna`. Los identificadores anteriores corresponden al diagnóstico histórico. El árbol de `61988a0` quedó recuperable en GitHub con el mismo hash de árbol. El Bridge de esta revisión declara 2.4.6.

Se agregaron propuestas de presupuesto y pedido con permisos por agente, vista previa y confirmación del propietario. La confirmación vuelve a verificar revisión, cliente, precios y disponibilidad bajo bloqueo. No reserva stock, cobra ni envía mensajes. La prueba SQL aislada cubre cambios de precio, confirmación repetida, pausa y aislamiento. Lint aprobado. Falta validación integrada con datos y modelo reales.

## Delegación restringida

La delegación permite consultar hasta cuatro perfiles activos autorizados por el propietario. Cada turno admite hasta tres consultas. El agente delegado recibe una pregunta concreta, su objetivo y las enseñanzas compartidas con el agente principal. Ejecuta una respuesta de texto sin herramientas, archivos, red ni delegaciones adicionales. Antes de devolverla se comprueban otra vez los permisos y la revisión. La configuración pausa el perfil principal.

Las pruebas locales de SQL y del canal cubren acceso entre negocios, cambios, pausa y cancelación. La ejecución con un modelo real y la instalación Windows siguen pendientes. El Bridge declara 2.4.7.

## Memoria entre visitas · revisión actual

Se implementó memoria optativa de preferencias explícitas de color y entrega. Solo usa clientes vinculados mediante confirmación del CRM. Conserva procedencia, vence a los 90 días y permite editar, olvidar, bloquear y volver a habilitar el aprendizaje. Las preferencias se excluyen al vencer. La limpieza se programa si existe pg_cron y también se intenta desde el despachador. Cambios de vínculo o de origen invalidan derivados y se revalida la memoria antes del envío automático. La memoria privada del propietario queda separada.

La prueba SQL local cubre dos conversaciones vinculadas, cliente ajeno, edición, olvido, caducidad y envío cancelado. El Bridge declara 2.4.8. El reconocimiento automático admite únicamente expresiones explícitas de un conjunto acotado. La identificación entre canales requiere vinculación humana al cliente correcto. No se comprobó el recorrido con un proveedor real.

## Validación general local

La última pasada de `npm test` aprobó 289 archivos Vitest, 1587 pruebas y 15 pruebas Node. También aprobaron lint, compilación, control de secretos, presupuesto de 33 rutas y typecheck del Bridge. La primera pasada encontró una prueba que fijaba la cantidad de herramientas en 14. Se reemplazó por comprobaciones de unicidad, presencia y paridad entre Edge y Bridge. Las pruebas SQL y de Bridge usan datos sintéticos. La matriz integral del plan y las pruebas reales siguen pendientes.

## Enseñanza con audio y video

Se agregó una cola privada y temporal para audio y video de hasta 16 MB. El Bridge usa los decodificadores y modelos locales existentes. La interfaz muestra el límite de 30 segundos de audio y tres fotogramas de video, permite cancelar y revisar el texto antes de enviarlo al entrenamiento. La carga exige propietario autenticado. El worker valida la reserva y solo descarga desde el origen privado configurado. La limpieza usa la API de Storage desde el despachador y después de procesar. Si ambos permanecen apagados, la limpieza de archivos pendientes espera a su próxima ejecución.

La prueba SQL cubre carga, propiedad, cancelación, reserva y limpieza. Dos pruebas del Bridge verifican límites y origen de descarga. La transcripción y los modelos de visión no se comprobaron con archivos reales en este entorno. El Bridge declara 2.4.9.
