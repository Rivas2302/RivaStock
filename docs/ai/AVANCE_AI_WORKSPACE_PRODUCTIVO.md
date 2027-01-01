# RivaStock AI Workspace productivo

Estado al 1 de enero de 2027. **Candidata local sin certificar.** No se modificaron producción ni staging, no se publicó el Bridge y no se enviaron mensajes a clientes. Esta revisión parte de `7bfafe0` en `feat/ia-workspace-productivo`.

## Matriz de aceptación

| Fase | Estado | Evidencia y pendiente |
| --- | --- | --- |
| P0 | Parcial | La auditoría y los diagnósticos locales están en la base anterior. Falta reproducir producto, envío, localidad y fotos con Luna real y medir la línea base. |
| P1 | Parcial | Navegación y tamaños se comprobaron previamente con datos ficticios. Falta validar conexión, cola, cancelación y recuperación con servicios reales. |
| P2 | Parcial | Contratos locales de perfiles y permisos verificados. Falta ejecutar dos agentes reales y comprobar denegación. |
| P3 | Parcial | Sesiones por política y compactación verificadas en contratos locales. Faltan reinicio real, continuidad, cambios de precio y stock, y mediciones p50 y p95. |
| P4 | Parcial | Corrección desde respuesta con extracción local revisable, propuesta con alcance, motivo y ejemplo, aprobación por revisión, restauración e incidencia técnica privada. Atención reutiliza su entrenamiento y pruebas existentes dentro del chat. Se excluye el texto de corrección de la extracción automática de memoria compartida. Faltan generación real, uso en otro chat y reversión con Luna. La comparación previa de objetivos internos todavía no está implementada. |
| P5 | Parcial | Búsqueda autorizada con stock disponible y precio máximo antes de paginar. Productos, ventas, categorías, movimientos, pedidos y documentos autorizados se presentan como entregables con enlaces al módulo. Las propuestas repetidas dentro del turno reutilizan su registro. Faltan la consulta y el presupuesto reales, cancelación y reintento, permisos y validación integrada de los entregables. |
| P6 | Bloqueado | Pasaron las verificaciones locales afectadas. Faltan A–H con Luna real, CI sobre el SHA definitivo, runtime Edge, firma oficial del Bridge 2.4.34 y compatibilidad Windows de la PC vinculada. No corresponde solicitar autorización de despliegue todavía. |

## Casos reales

| Caso | Estado | Evidencia pendiente |
| --- | --- | --- |
| A | Bloqueado | Consulta, seguimiento, pausa y reinicio del worker con recuerdo. |
| B | Bloqueado | Cambio de producto sin arrastrar restricciones. |
| C | Bloqueado | Cambio controlado de precio y stock en una fuente aislada. |
| D | Bloqueado | Fotos autorizadas y texto coherente. |
| E | Bloqueado | Captura ficticia revisada, propuesta, prueba, aprobación, otro chat y reversión. |
| F | Bloqueado | Dos agentes y seguimiento de la cola. |
| G | Bloqueado | Herramienta permitida y denegada según perfil. |
| H | Bloqueado | Cancelación y reintento sin duplicar efectos. |

Las reglas de envío deben comprobarse según destino y segmento. La regla minorista de General Pico no debe extenderse a revendedores ni a otros negocios.

## Verificaciones locales de esta continuación

- 16 pruebas dirigidas de interfaz y contratos en 6 archivos. Después se verificaron la integración de entrenamiento de Atención y el registro de herramientas, incluidas la conservación del borrador y su incorporación explícita.
- PGlite verificó la migración adicional, aislamiento de resultados, incidencias, revisiones, duplicados y filtros de precio y stock. Los datos son ficticios y no acreditan ejecución de Luna.
- Seis pruebas dirigidas del Bridge verificaron privacidad de correcciones y recuperación de sesiones. El typecheck del Bridge 2.4.34 y `npm run lint` pasaron.
- El build directo de Vite y los presupuestos de 33 rutas pasaron. `check:no-secrets` pasó. Cuatro archivos Edge pasaron comprobación sintáctica de TypeScript, sin ejecución en Deno.
- Las pruebas completas de la base anterior registraron dos fallos de creación de enlaces por permisos de Windows y una omisión. Se conservan como pendientes.

## Bloqueos de entorno

El intento real con Codex y modelo `gpt-6-luna`, esfuerzo `xhigh`, terminó sin respuesta. El entorno informó fallos de autenticación, conexión y permisos, y mantiene la red del sandbox deshabilitada. Docker no pudo conectar con su motor. No se alteraron sus servicios ni se copiaron credenciales.

No hay fuente de firma oficial configurada en este entorno. El Bridge 2.4.34 es código de desarrollo sin paquete oficial firmado. Tampoco se ejecutaron las funciones en un Supabase aislado ni se obtuvo CI para el SHA nuevo.

Para cerrar, hace falta un entorno autorizado con Codex autenticado y accesible, Supabase aislado y runtime Edge, acceso a la firma oficial sin exponer la clave y un Windows que permita las pruebas de enlaces. Ejecutar los casos reales y registrar evidencia anonimizada, verificar el paquete y CI en el SHA exacto y completar el checklist de publicación.

El borrador de publicación y reversión está en `PR_AI_WORKSPACE_PRODUCTIVO.md`.

## Revisión de bloqueos P6 desde `7bfafe0`

| Bloqueo | Resultado |
| --- | --- |
| Supabase CLI | La comprobación de versión escribía telemetría en el perfil protegido y daba un falso `npm_supabase`. Se aisló su perfil temporal. `--check` ahora devuelve el diagnóstico sin escribir un informe en el perfil. Verificó 263 migraciones y detectó `docker_unavailable`. |
| Continuidad de chats | La Edge Function omitía el historial general cuando faltaba el identificador del proveedor. Ahora recupera el historial autorizado en ambos casos. Pasó el contrato PostgreSQL dirigido y la comprobación sintáctica TypeScript. Falta ejecutar Edge y Luna reales. |
| Enlaces Windows | Dos pruebas fallan al crear la unión de directorios con `EPERM`, antes de invocar la limpieza del Bridge. También falló la creación nativa de una unión en la carpeta temporal permitida. La protección del producto sigue sin validación en un Windows que permita esa operación. |
| Firma | El verificador ahora contrasta todos los archivos distribuidos con los objetos Git del commit limpio y la clave pública independiente. Pasaron las pruebas del verificador y el contrato local de empaquetado de 81 archivos. La firma oficial 2.4.34 sigue pendiente. |
| CI | La rama y el SHA local no están disponibles en el repositorio conectado. Se preparó un flujo sin despliegue para las pruebas Windows afectadas y el chequeo Deno de las dos Edge Functions. Su ejecución en el SHA final sigue pendiente. El chequeo Deno no sustituye el runtime Edge. |
| Servicios | Docker no ofrece un motor local accesible desde este entorno y el perfil Codex vinculado no permite crear rutas. No hay respuesta real de Luna. El staging conectado sigue sin las migraciones de la candidata, por lo que su estado no acredita P6. |

La prueba posterior con Luna `xhigh` aisló temporalmente el perfil mediante el procedimiento existente. El perfil original impedía crear rutas (`OS error 5`). La ejecución aislada registró reconexiones del transporte y terminó sin respuesta tras unos 19 segundos. Se corrigió el Bridge para esperar los eventos de reconexión y conservar el fallo terminal. La prueba dirigida y el typecheck del Bridge pasaron. La prueba real del flujo siguió bloqueada por la conexión. El perfil temporal se eliminó.

La verificación completa del empaquetado se probó con una clave efímera exclusiva del test y 81 archivos contrastados con Git. Esa prueba valida el verificador y el empaquetado. La firma oficial permanece pendiente.

El ejecutor existente de Luna valida atención comercial y un flujo de bandeja. Esos resultados no certifican los recorridos nuevos A–H del workspace. La comparación previa de objetivos internos continúa pendiente y requiere evaluar su efecto sobre P4. Los casos reales, el runtime Edge y la firma oficial siguen siendo condiciones de cierre.

### Intervenciones y secuencia de cierre

1. Usar Windows con Docker local operativo, un perfil Codex ya autenticado y permiso para crear uniones. No reiniciar Docker ni modificar el Bridge vinculado desde este procedimiento.
2. Ejecutar `node --import tsx scripts/validate-ai-isolated.mjs --check` para comprobar el entorno. Las pruebas aisladas requieren una copia limpia. El modo `--run --closure` cubre el flujo dirigido histórico y no acredita por sí solo A–H.
3. Ejecutar A–H con Luna real en un entorno descartable que incluya las Edge Functions de la candidata, conservando evidencia anonimizada por caso. Confirmar que ningún envío llegue a canales externos.
4. Ejecutar el CI del SHA exacto en una rama sin despliegues automáticos. Preparar el Bridge con el firmador oficial existente y verificarlo desde una copia limpia con `node scripts/verify-ai-bridge-release.mjs MANIFEST PACKAGE TRUSTED_PUBLIC_KEY 2.4.34 SOURCE_DIRECTORY COMMIT_COMPLETO`. La clave pública debe proceder de una fuente independiente y confiable. Guardar los artefactos fuera del repositorio.
5. Completar la matriz y el checklist del PR con resultados efectivos. Solicitar autorización específica antes de cualquier despliegue.
