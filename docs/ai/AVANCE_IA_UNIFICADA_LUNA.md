# Continuidad de IA unificada

## 2026-12-28 · U0–U8 · desarrollo local y rama independiente

Base remota verificada `9642728167cfaec08c5e5de7cf86a21d39dd6b6f`. Copia de trabajo `/workspace/scratch/32b574fe2d4f/RivaStock`. Rama `feat/ia-unificada-luna` en GitHub. El usuario autorizó subir esta rama y prohibió fusionar con main o desplegar. No se realizaron despliegues ni activaciones.

El árbol exacto del commit local `61988a0` se guardó en GitHub como `ab81bdf0708ecfd40ee25bab966af2950b508e29`, árbol `25b26dac3ed21d4c44d6c727726107355f89984a`. La identidad del commit remoto cambia por sus metadatos. Los siguientes árboles se verificaron antes de actualizar la referencia sin fuerza. La carpeta original Windows y el prototipo citado por el plan no están montados.

| Entrega | Implementación y verificación local | Pendiente |
| --- | --- | --- |
| U0 | Base remota y copia aislada identificadas. Pruebas generales y corrección de expectativas de registro MCP. | Comparación directa con el prototipo y recorrido integrado con dos negocios. |
| U1 | Registro de versiones, permisos por destino y versión, revocación, importación de FAQ y activación optativa. Pruebas SQL aisladas. | Ensayo de instalación y actualización completas con todo el esquema y migración de Skills heredadas. |
| U2 | Chat de enseñanza, propuestas independientes por mensaje, borradores, edición, restauración, simulación comparada y revisión de correcciones. | Validación con Luna real. |
| U3 | Contexto por posición, compactación, invalidación, presupuesto en bytes, referencias y preferencias entre visitas con identidad confirmada y olvido. Skills versionadas y selección por permisos. | Evaluación semántica con modelo real y medición por tokens. |
| U4 | Valoraciones, agrupación por similitud con índice temporal, silencio por grupo y revisión de una regresión vinculada a cada corrección. | Revisión previa de políticas, Skills de atención y modelo de respuestas. Las regresiones relacionadas bloquean la activación si fallan. Quedan pendientes los cambios de código del generador y otras áreas. |
| U5 | Medición por etapa, prioridad de inferencia y pruebas sintéticas con 1, 5, 10 y 25 conversaciones. Se conserva el adaptador SDK. | Comparación integral con base y proveedor reales, cuotas, transferencia y recuperación del despacho en staging. |
| U6 | Perfiles internos, creación guiada por conversación, permisos de lectura, acciones comerciales confirmadas y delegación de texto con alcance acotado. Pruebas SQL y del Bridge. | Recorridos completos de los seis perfiles y confirmación con modelo real. |
| U7 | Entrada de texto y dictado, extracción de documentos e imágenes, cola privada de audio y video, borradores de marketing y automatizaciones internas. | Validar formatos, modelos locales, imagen final y programador real en entorno autorizado. |
| U8 | Controles generales, contratos del Bridge, pruebas SQL y 111 casos de contratos deterministas en la batería seleccionada. | Matriz completa del plan con resultados integrados, staging, Deno, Windows, interfaz multidispositivo y modelo real. |

## Componentes y límites

Las migraciones aditivas propias llegan hasta `20261228227000_ai_change_preflight.sql`. Las pruebas SQL usan PostgreSQL WASM y datos sintéticos, con fixtures separados por capacidad. No demuestran por sí solas instalación completa sobre Supabase. El Bridge declara 2.4.13 y evita generar la rama de comparación cuando repite una regresión. El paquete local de desarrollo carece de firma de actualización y no se instaló en la PC del propietario.

La agrupación usa vectores cuando están disponibles y coincidencia de huella como alternativa. La evidencia temporal vence a los 30 días y se limpia en el despachador. Las correcciones requieren una prueba completada, una expectativa y revisión explícita. Si cambian la propuesta, las reglas, las Skills o el modelo, la revisión deja de ser válida. Las correcciones de políticas repiten automáticamente las pruebas de otras correcciones aprobadas antes de activar la propuesta. Hay un máximo de tres simulaciones activas y 20 repeticiones por negocio en 24 horas. Una prueba pendiente o fallida impide aprobar. Los cambios de Skills de atención y del modelo de respuesta también se preparan y prueban antes de activarse. La revisión incluye la expectativa del dueño y la repetición de correcciones aprobadas. Las Skills de otros destinos y cambios de código del generador requieren validación adicional.

## Pruebas y continuidad

Ver `docs/ai/MATRIZ_ACEPTACION_IA_UNIFICADA_LUNA.md`, `docs/ai/VALIDACION_IA_UNIFICADA_LUNA.md`, `docs/ai/benchmark-contexto-local.json` y `docs/ai/benchmark-cola-local.json`. Las pruebas de sockets MCP y la inferencia real requieren un entorno que los permita. No se utilizaron credenciales ni canales reales.

Quedan por completar la revisión de cambios de código del generador y de Skills de otros destinos, la equivalencia semántica con búsqueda vectorial y las verificaciones de instalación y recorridos integrados en un entorno descartable autorizado.

## Publicación posterior y reversión

Cualquier despliegue requiere autorización nueva. Verificar la punta de main y los cambios concurrentes, ensayar las migraciones y el Bridge firmado en un entorno aislado, y respaldar base y Storage con verificación según AGENTS.md antes de modificar una base persistente. Preparar esquema y funciones compatibles antes de activar un piloto por negocio.

Ante un cruce de datos, acción indebida o respuesta obsoleta, pausar el flujo afectado y reconciliar las entregas ambiguas. Volver a una versión compatible que mantenga las revocaciones. Conservar revisiones y auditoría. Nunca restaurar una base encima de ventas nuevas.
