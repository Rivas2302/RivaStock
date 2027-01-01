# RivaStock — memoria de desarrollo

Este archivo es el contexto compartido de los agentes de código que trabajan en este repositorio. Codex lo lee como instrucciones del proyecto; CLAUDE.md lo importa para Claude Code. Es memoria del proyecto de desarrollo, no la biblioteca de IA visible para clientes.

## Secretos

- Nunca ejecutes un comando que imprima claves, tokens, contraseñas, cadenas de conexión o `PGPASSWORD`. Si necesitás un valor, leelo dentro de un proceso y usalo sin mostrarlo.
- No ejecutes `supabase projects api-keys` sin un filtro que excluya las claves; no uses `cat`/`type` para `.env`, `env`, `vercel env pull` hacia la consola, ni volcados de `Get-ChildItem Env:`.
- No ejecutes `supabase db dump --dry-run` directamente en la consola. Usá solo `npm run backup:db`, que captura la salida sensible en memoria y la descarta.
- Antes de una migración, ejecutá `npm run backup:db -- --with-storage` y exigí `verification: "passed"` para Postgres y Storage. El script captura en memoria las claves necesarias, respalda todos los buckets detectados y deja `storage-manifest.json` fuera del repo; si una ejecución queda marcada como no verificada, se puede reanudar con `--backup-dir` apuntando a esa carpeta. Storage actualmente requiere el JWT `service_role` legacy en `Authorization`, además del `sb_secret_` en `apikey`; ambos permanecen solo en memoria y el JWT se limita a `storage/v1`. Este consumidor impide cerrar A1 o desactivar las claves legacy hasta migrar Storage a credenciales de servidor sin JWT. Para un respaldo solo de archivos, usá `npm run backup:storage`; nunca llames la CLI de claves directamente desde la consola.
- Nunca guardes claves, contraseñas, tokens o contenido de `.env` en archivos versionados, logs, capturas o mensajes.
- Si una salida muestra un secreto, dejá de usarlo y registrá el incidente en `docs/ai/OWNER_ACTIONS.md` sin copiar el valor.

## Despliegues a producción

- A producción (Vercel, Edge Functions, migraciones, descargas) solo se despliega desde `main` ya pusheado. Nunca desde ramas ni desde cambios locales. Si hace falta probar una rama, usá un deploy de Preview, nunca Production.

## Producto y arquitectura

RivaStock es una aplicación de gestión de negocios, construida con React, TypeScript y Vite. Supabase provee autenticación, Postgres y Edge Functions; la aplicación web se despliega en Vercel. El proyecto también contiene la extensión de Facebook y un AI Bridge local.

El AI Bridge permite que una PC vinculada reciba tareas de texto de RivaStock y las ejecute con un proveedor local configurado en esa PC. La consola mantiene tareas puntuales; la sección Chats agrega conversaciones persistentes, con un turno de cola por chat:

1. La app crea una tarea en la cola de Supabase y guarda el modelo, esfuerzo y opciones de contexto.
2. El worker local consulta la Edge Function por HTTPS saliente. No abre un puerto entrante y procesa una tarea por vez.
3. El worker usa Codex SDK/CLI o Claude Code, y devuelve el resultado a RivaStock para mostrarlo en la consola y en Tareas recientes.

Cada negocio debe mantener aislados su vínculo, sus datos y su biblioteca. El objetivo de producto es que cada cliente pueda vincular su propia PC e iniciar sesión con su proveedor. El único uso confirmado en esta conversación es el entorno del propietario; antes de anunciar compatibilidad comercial, verificar las condiciones vigentes de cada proveedor y probar el flujo con otra cuenta.

## Estado actual del AI Bridge

- **Histórico, 26/10/2026:** AI Bridge 1.9.0 estaba instalado en la PC vinculada; el dueño confirmó “Conectado” y el worker envió heartbeat reciente a producción. `ai-bridge` estaba ACTIVE v10 con `verify_jwt=false`.
- **Verificado el 02/11/2026:** AI Bridge 1.18.0 se instaló en la PC vinculada con el actualizador estándar. Se comprobó un único worker, heartbeat reciente y estado “Conectada”. Las pruebas B2 de memoria se completaron en producción el 03/11.
- C1 agregó borrado de chats y tareas de texto desde la UI, retención configurable y limpieza de sesiones locales por lápida. Se verificó el borrado de chats/tareas de prueba y la limpieza local de una sesión. La retención de producción sigue en “Sin borrado automático”. El borrado solo permite `text_generation`; la app rechaza `knowledge_organize`.
- Claude Code 2.1.310 cumple el mínimo aplicado por el worker (2.1.248). El dueño autorizó habilitarlo; `AI_BRIDGE_ENABLE_CLAUDE=true` y `CLAUDE_CODE_GIT_BASH_PATH` están configurados en el `.env` local y el worker se reinició. La tarea real de Claude terminó interrumpida y el probe restringido no produjo salida. C2.2 y la parte Claude de C5.4 están diferidas como opcionales; no afirmar que Claude funciona ni reintentar hasta que cambie esa decisión.
- El usuario confirmó que el instalador de Windows funciona después de corregir el error que ocurría cuando no existía la carpeta CODEX_HOME.
- El selector de Codex ofrece GPT-6 Luna, GPT-6.1 Sol y GPT-6 Astra, además de esfuerzo Bajo, Medio, Alto y Muy alto. Muy alto se envía como xhigh. El modelo y el esfuerzo quedan guardados y se muestran en la tarea.
- La integración usa el inicio de sesión local del proveedor en el CODEX_HOME aislado del Bridge; no configura una API key de OpenAI Platform por cliente dentro de RivaStock. Esto sigue usando el servicio de Codex/OpenAI.
- En la última revisión de esta conversación, la app de producción mostraba el Bridge conectado y el selector actualizado. Estos estados son temporales: verificarlos antes de usarlos como evidencia actual.
- El código local agrega chats persistentes en `AIHub`: `ai_chats` y `ai_chat_messages` guardan historial por UID propietario, con lectura protegida por RLS y escrituras mediante una función transaccional.
- Cada chat fija proveedor y configuración de Codex. El Bridge reanuda Codex con `resumeThread` y Claude Code con `--resume`; los identificadores opacos quedan en Supabase. Los archivos de sesión del proveedor se mantienen en la PC vinculada. Las carpetas de trabajo por chat quedan en `AI_BRIDGE_SESSION_DIR` (por defecto `%USERPROFILE%\.rivastock-ai-bridge\sessions`).
- La implementación quedó en el commit `9afdce1` (`feat(ai): add persistent chats`), pusheado a `origin/main`. En 2026-10-20 se desplegó en `RivaStock_Oficial` (producción): migración `20261020014931_persistent_ai_chats` aplicada y Edge Function `ai-bridge` versión 8 activa. Vercel reportó éxito para el commit. El staging aislado `RivaStock_Staging_AI` (`unrzysmpbyskjcxxzhgg`) se creó el 2026-11-22; no contiene datos copiados de producción. Se verificaron tablas, RLS, permisos y que el identificador de sesión del proveedor no se exponga; no se ejecutó un turno real con Codex o Claude.
- El actualizador in-place se corrigió en `84e4fd5` para decodificar el `.ps1` descargado. En `db49483` se agregó una reserva de actualización transaccional en Supabase y una parada cooperativa del Bridge; el Edge Function `ai-bridge` quedó en versión 9 y sus migraciones de actualización segura están en producción. El commit `f6ef405` publica el paquete 1.4.2: el updater inicia el worker en un proceso Node desacoplado de la consola, crea un acceso directo en Inicio para volver a arrancarlo al iniciar sesión y preserva configuración/sesiones. Vercel reportó éxito. Se ejecutó el actualizador de producción en la PC vinculada: pasó 1.4.1→1.4.2, la consola anterior terminó y el nuevo worker siguió activo. Se verificaron un proceso, bloqueo activo, acceso directo de Inicio, dispositivo `idle`, `current_job_id = null`, `update_requested = false` y heartbeat reciente. Los commits `db49483`, `43ec965`, `64a4811`, `dc7127a` y `f6ef405` están en `origin/main`.
- En `beed5bb` (paquete 1.4.3) se ocultó la ventana que abría el SDK de Codex al ejecutar tareas. En `21084bc` (paquete 1.4.4) el acceso de Inicio pasó de PowerShell a `wscript.exe` con un lanzador VBS oculto. Ambos commits están en `origin/main` y Vercel reportó éxito. En la PC vinculada se instaló 1.4.4 desde el paquete público: quedó un solo worker, sin procesos de Windows Terminal, y la UI de producción mostró “Conectada”. El lanzador oculto se ejecutó y terminó mientras el worker siguió activo; falta verificarlo tras otro inicio de sesión de Windows.

### Sesiones y memoria

- Las tareas puntuales de Codex siguen iniciando hilos nuevos; los chats de RivaStock conservan y reanudan su hilo por chat. No aparecen como chats nuevos en Codex Desktop.
- Las tareas puntuales de Claude Code siguen sin persistencia; los chats de RivaStock conservan y reanudan su sesión por chat en la PC vinculada.
- La memoria compartida de IA se recupera antes de responder y se extrae después de los turnos de chat con Codex usando `ai_function_settings` (Codex · GPT-6 Luna · Bajo). Se validaron recordar, recuperar, actualizar, archivar, deshacer, bloqueo sensible y modo de confirmación en producción. Los chips de cambios asíncronos se actualizan en el chat sin reabrirlo. La prueba de memoria con Claude no está certificada.
- La pantalla de Chats muestra hasta 100 mensajes por chat y hasta 50 chats recientes. Hay borrado de chats y tareas de texto, más retención configurable; no hay compactación de contexto. Los trabajos internos `knowledge_organize` no se borran desde C1.
- Skills y documentos de conocimiento de la cuenta se adjuntan automáticamente a tareas de Codex y Claude. El contexto del proyecto es opcional y usa una lista acotada de archivos; el catálogo e inventario también son opcionales y limitados.
- La biblioteca heredada `ai_workspace_files` pasa Skills como texto de contexto. Conocimientos es un módulo separado con embeddings, búsqueda semántica e híbrida.
- El código del Bridge habilita en Codex búsqueda web en vivo, herramientas de terminal y archivos, y acceso completo a la PC vinculada sin aprobación por acción. El token de vínculo no se pasa al entorno del proceso, pero los archivos accesibles al usuario de Windows (incluido el `.env` del Bridge) siguen al alcance del acceso completo. Los datos comerciales siguen llegando como contexto acotado al tenant, sin conexión directa general a la base de datos.
- El dueño confirmó AI Bridge 1.9.0 conectado en la PC vinculada el 26/10/2026. Los logs del worker quedan en `%USERPROFILE%\.rivastock-ai-bridge\logs\worker.log`.

## Decisiones y objetivos del propietario

- Mantener el selector de modelo y esfuerzo para controlar calidad, latencia y uso de la suscripción local.
- Dar a cada negocio una biblioteca administrable de Skills y conocimiento, separada por cuenta.
- Mantener chats persistentes dentro de RivaStock, con una experiencia parecida a Codex, sin confundirlos con la consola actual de tareas puntuales.
- Permitir más adelante crear o modificar Skills desde el chat, con revisión antes de guardar.
- Diseñar RAG por negocio cuando la biblioteca crezca: ingestión, fragmentación, embeddings, recuperación y controles de acceso por tenant.
- Ser preciso sobre el proveedor: el login local evita configurar una API key de Platform en RivaStock, pero no elimina el uso del servicio de Codex/OpenAI. No prometer que todos los planes permiten cualquier integración o uso comercial sin comprobar las reglas actuales.

## Estado actual de Conocimientos

- Fases 1–5, Fase 4b y cierre C1/C3/C4 están desplegados en `RivaStock_Oficial`; T0.2 quedó reconciliado. Las migraciones de Conocimientos y la de C1 aparecen aplicadas. `knowledge` está ACTIVE v3 y `ai-bridge` ACTIVE v10, ambas con `verify_jwt=false`.
- Conocimientos administra documentos, carpetas, categorías, etiquetas y versiones; ofrece cuota de 500 MB, extracción PDF/DOCX/texto/Markdown, OCR local por defecto para imágenes y PDF escaneados, indexación `multilingual-e5-small` y búsqueda híbrida con fallback por palabras clave. La vista previa del PDF multipágina se validó en producción con un documento de cinco páginas.
- Organizar con IA genera propuestas revisables y mantiene capturas junto a los pasos. AI Bridge 1.7.0 habilitó capturas para Codex; 1.8.0 agrega recuperación para chats y tareas.
- F5 consulta solo documentos publicados e indexados, almacena fuentes por tarea, encuadra el contexto como dato no confiable, muestra chips K1… en Chat y Tareas y deja activar top_k y similitud mínima desde Administración. searchKnowledge ofrece un contrato reutilizable en navegador. Skills, publicaciones, asistente técnico y cotizador todavía no lo consumen.
- La migración 20261026020609_knowledge_chat_retrieval creó knowledge_settings y ai_job_knowledge_sources, con RLS, knowledge_update_settings y knowledge_worker_retrieve. La Edge Function valida worker_retrieve y el Bridge 1.8.0 recupera embeddings antes de responder; un fallo de recuperación no bloquea el turno.
- El dueño confirmó Bridge 1.8.0 durante la validación F5; la validación posterior confirmó Bridge 1.9.0. En producción se probó Chat y Tareas con respuestas correctas y chips de fuentes, la configuración desactivada produjo cero fuentes y luego se restauró a activa; una instrucción maliciosa recuperada fue tratada como dato no confiable.
- El backup lógico previo a F5 está fuera del repo en %USERPROFILE%\rivastock-backups\20261026T021419Z: 67 tablas, 13.242 filas, 365 objetos assets, 2 objetos knowledge y 92 migraciones; los conteos exactos de cada tabla coincidieron con las filas exportadas. Incluye datos sensibles de producción y debe conservarse con acceso restringido.
- Las verificaciones locales de F5 pasaron: lint, 540 pruebas en 88 archivos, build, perf:check, typecheck del worker y 39 pruebas. El bundle inicial es 207.466 bytes gzip JS y 21.518 bytes CSS. La auditoría registra 2 vulnerabilidades moderadas y 1 alta en dependencias de desarrollo del frontend, y 2 altas en sharp vía transformers 3.8.1; el arreglo del worker requiere un salto incompatible de Transformers, no se forzó.
- La limpieza final desde la app dejó cero documentos, chats, mensajes, tareas `text_generation`, propuestas, fuentes QA y lápidas de chat sin confirmar. Permanecen seis filas históricas `knowledge_organize` con contenido QA; el RPC `ai_delete_task` las rechaza por diseño. `knowledge_events` conserva auditoría y las búsquedas QA caducan según su retención. No borrar estas trazas por SQL.
- `RivaStock_Staging_AI` está conectado para validaciones aisladas; todavía no hay una cuenta de prueba ni un Bridge vinculado para validar Conocimientos y el bot de extremo a extremo. El único uso de Bridge confirmado es el del propietario; antes de ofrecer compatibilidad comercial, revisar las condiciones actuales de cada proveedor y probar con otra cuenta.

## Próximas brechas confirmadas

1. C2.2 de Claude está diferida como opcional: CLI 2.1.310 y configuración habilitada, pero el probe no respondió y la tarea de producción fue interrumpida. No reintentar ni presentarlo como proveedor validado.
2. Quedan seis trazas QA `knowledge_organize` fuera del borrado C1, que rechaza ese tipo. Para borrarlas haría falta diseñar y autorizar un flujo específico; no usar SQL directo.
3. `RivaStock_Staging_AI` existe y permanece aislado de producción. Crear una cuenta de prueba y completar la validación de Conocimientos y el bot antes de promover cambios de esos módulos.
4. Word no tiene vista previa en la UI. La selección de Skills desde una respuesta y la Fase 6 opcional para colaboradores no están implementadas.
5. La recuperación de chats consulta el mensaje actual, no todo el historial; preguntas cortas de seguimiento pueden obtener menos fuentes. Revisar el enfoque al aumentar el uso.
6. Revisar la búsqueda por negocio al superar aproximadamente 100.000 fragmentos. Codex tiene acceso amplio a la PC; encuadrar contenido como no confiable reduce, pero no elimina, el riesgo de inyección.

## Estado de Flujo de Caja y Reportes

- El 29/11/2026 se desplegaron a producción los commits `d9894a1` y `2d2de3f`. Vercel marcó como exitoso el despliegue del commit final y `/version.json` confirmó el build `2d2de3f6d2c1cd6a7eeb01ce0925cee3aa4b5acd`.
- `/caja` separa el saldo pagado acumulado, con corte visible y desglose por efectivo, transferencias y otros medios, de los ingresos, gastos y diferencia del período. Incluye hoy, semana, mes, rango personalizado e historial.
- Los filtros por medio, categoría, estado, origen, importe y búsqueda alimentan la misma lista, subtotal y exportaciones. Ventas por cobrar y movimientos pendientes de Caja se muestran por origen.
- El efectivo esperado de un cierre parte del efectivo contado en el último cierre y suma los movimientos de efectivo pagados registrados después. Sin cierres previos, parte del saldo neto histórico de efectivo. `/caja` incluye historial de cierres y acceso a las ventas de origen. No requirió migraciones ni cambios de Edge Functions.
- En `/reportes`, el gráfico de cobros por medio usa un único anillo para evitar el desalineamiento de las dos capas anteriores.
- La auditoría de Configuración corrigió el formato de moneda de `QuoteDocument.tsx`; `npm run lint` y `npm run build` pasaron en el worktree aislado usado para el despliegue.

## Estado de Configuración

- El 29/11/2026 se desplegó a producción el commit `0cd8589` (`feat(settings): implement configuration audit improvements`). Vercel lo marcó como exitoso y `/version.json` confirmó el build `0cd85893104c74e6ba1006137aee1f7ff12c0298`.
- Mantenimiento ahora es una revisión de solo lectura. Busca coincidencias exactas de campos de negocio creadas dentro de una ventana breve, no agrupa cobros solo por `saleId`, muestra ventas y cobros asociados para comparar y no elimina datos. Las correcciones se hacen desde Ventas o Caja para preservar stock, cuenta corriente y trazabilidad.
- El nombre del perfil se guarda por separado. Cambiar contraseña pide la actual, nueva y confirmación; Supabase Auth valida la actual y Configuración ofrece recuperación por correo.
- Catálogo online tiene ruta propia (`/catalogo-online`) y cuatro áreas: Diseño, Productos y categorías, Pedidos y WhatsApp, y Datos públicos. Integra vista previa del borrador en escritorio/celular, controles para ver/descargar/cambiar portada, fotos circulares y fuente de imagen por categoría, más búsqueda y categorías junto a los productos públicos.
- Datos públicos incluye “Vista previa al compartir”: título y descripción Open Graph editables, imagen propia o composición de logo y fotos de productos, y copia del enlace. La metadata pública se lee desde `catalog_config.presentation`; el render del link se resuelve en la Edge Function `share`, usando el bucket público `assets` existente, sin migración.
- El 30/11/2026 el video de portada sigue siendo opcional y admite tanto una URL HTTPS como un archivo adjunto MP4/WebM de hasta 50 MiB. La carga usa TUS con progreso, y el bucket público `catalog-media` permite servirlo al catálogo con escrituras restringidas por RLS al permiso `config.write`; las subidas respetan la cuota global de Storage. Sin video, se conservan los fondos actuales. La migración `20261130220358_catalog_video_storage` quedó aplicada y verificada en producción. La copia de respaldo completa se realizó después de aplicar esta migración (no antes) y pasó la verificación: 110 tablas y 3.554 objetos de Storage. Para futuras migraciones, completar y verificar el respaldo antes de aplicar DDL. El código de carga todavía no está desplegado. Copiar el enlace del catálogo confirma la acción con estado visual y animación respetuosa de `prefers-reduced-motion`.
- Se quitó el acceso duplicado a Revendedores y el enlace de Facebook de Configuración. El enlace público de Facebook se administra junto con Instagram en Datos públicos; se aclaró que el teléfono y email del negocio aparecen en presupuestos, mientras WhatsApp y email del catálogo pertenecen al catálogo.
- La carga de video requirió `20261130220358_catalog_video_storage` en producción; no se borraron datos ni se alteraron registros comerciales.

## Estado de analítica del catálogo

- `/reportes/catalogo` reúne visitas, sesiones aproximadas, interacción, conversión, canales, fuentes, productos, dispositivos, horarios y tendencias; ofrece gráficos isométricos 3D y exportación CSV. El catálogo de eventos en base de datos permite añadir nuevas métricas sin alterar el contrato del panel.
- La instrumentación registra vistas, búsqueda sin almacenar el texto, filtros, productos, compartir, carrito e inicio de checkout. Las tres rutas de pedido usan RPC con analítica y conservan el RPC anterior como respaldo ante migración ausente.
- La ampliación de categorías y productos agrega selección por categoría, aperturas/vistas de productos, carrito, WhatsApp, compartidos y pedidos. Los productos se ordenan por vistas directas más aperturas; el panel exporta estos rankings a CSV. La selección de filtros por categoría empieza a desglosarse desde la migración `catalog_analytics_category_product_breakdown`; las selecciones previas no se pueden reconstruir.
- El reporte agrega categorías de eventos por `category_id` y guarda el nombre observado al registrar el evento. Los pedidos por categoría se asignan usando la categoría actual del producto; si se cambia un producto de categoría, esa atribución histórica puede variar.
- El 30/11/2026 se desplegó a `main` el commit `63b50c45eca10b9cb926666c85d7143cc6cef940`; Vercel reportó éxito. `/reportes/catalogo` está disponible en `rivastock.vercel.app/reportes/catalogo`, enlazado desde Reportes → Catálogo.
- La migración se aplicó en staging y producción. Staging registró `20261130144254` (`catalog_analytics`) y `20261130144607` (`catalog_analytics_acl_fix`); producción registró `20261130171353` y `20261130171403`. Las historias de migración difieren entre entornos; resolver esta diferencia antes de intentar sincronizarlas con Supabase CLI.
- La ampliación de breakdown se aplicó por MCP en staging (`20261130182212`) y producción (`20261130182459`). Agrega `category_id`, el RPC de captura V2 (manteniendo compatible el RPC anterior) y `get_catalog_analytics_breakdown`; la lectura exige `authenticated` y permiso `ventas.read`, el cliente anónimo no puede leer las tablas ni el reporte.
- Las tablas nuevas tienen RLS y no conceden lectura directa. El RPC público valida eventos permitidos; las funciones internas de pedidos no se pueden ejecutar desde `anon` ni `authenticated`; el RPC de reportes solo se ejecuta como `authenticated` y valida `ventas.read`.
- No se guardan IP, búsquedas escritas ni datos personales del comprador. La sesión usa un hash efímero; la atribución se limita a host de referencia y UTM. El histórico previo a la primera migración no se reconstruye.
- El propietario autorizó el despliegue en producción sin validación E2E en staging. Compilación y lint pasaron; se comprobó esquema y ACL en producción y la pantalla real carga sin error. No se creó un pedido de prueba; falta validar pedidos de extremo a extremo en staging antes de hacer esa prueba en producción.
- No se guardan IP, búsquedas escritas ni datos personales del comprador. La sesión usa un hash efímero; atribución limitada a host de referencia y UTM.

## Puntos de entrada útiles

- Pantalla de IA: src/pages/AIHub.tsx
- Chats persistentes: src/components/AIChats.tsx
- Editor de Skills y conocimiento: src/components/AIWorkspace.tsx
- Cliente de tareas: src/lib/aiBridge.ts
- Persistencia de archivos de conocimiento: src/lib/aiWorkspace.ts
- Búsqueda semántica y fallback: src/lib/knowledge/search.ts
- Administración RAG: src/components/knowledge/KnowledgeAdmin.tsx
- Edge Function worker-only: supabase/functions/knowledge/index.ts
- Migraciones de RAG: supabase/migrations/20261025184236_knowledge_vector_extension.sql y supabase/migrations/20261025184450_knowledge_rag.sql
- Worker local: tools/rivastock-ai-bridge/src/index.ts
- Proveedores y política de ejecución: tools/rivastock-ai-bridge/src/providers.ts
- Sincronización y composición del contexto: tools/rivastock-ai-bridge/src/workspace.ts
- Guía de instalación: AI_BRIDGE_SETUP.md
- Migración inicial de la integración: supabase/migrations/0076_ai_bridge.sql
- Migración de chats persistentes: supabase/migrations/20261020014931_persistent_ai_chats.sql

## Workspace productivo en desarrollo

- La rama `feat/ia-workspace-productivo` contiene organización y paginación de chats, sesiones por política, compactación, correcciones revisables con extracción local e incidencias privadas, y entregables de herramientas autorizadas. El Bridge de desarrollo queda en 2.4.34.
- La entrega sigue sin certificar con Luna real. No se aplicaron migraciones ni se publicó el paquete. Consultá `docs/ai/AVANCE_AI_WORKSPACE_PRODUCTIVO.md` antes de solicitar autorización de despliegue.

## Cómo mantener esta memoria

- Usá este resumen como contexto inicial, pero verificá el código, las migraciones y el despliegue antes de afirmar que un estado sigue vigente.
- Actualizá este archivo cuando se confirme una decisión duradera o cambie una brecha importante. Guardá decisiones, límites y estado; no transcripciones completas.
- Nunca guardes tokens, claves, cookies, callbacks de autenticación, contenido de .env ni otros secretos en archivos versionados.
- Revisá git status antes de editar y conservá cambios locales que no pertenezcan a tu tarea.
- Para trabajo de automatización o extensión de Facebook, seguí la guía específica en docs/automation/facebook-agent-handoff.md. Sus límites de producción aplican a ese flujo, no a tareas ajenas a Facebook.
