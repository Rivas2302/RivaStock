# RivaStock 2.0 · Plan de ejecución para GPT-6 Luna

**Objetivo de producto** · Enseñar una vez desde Conocimientos, comprobar qué cambia y reutilizarlo en todos los agentes autorizados del negocio.

**Edición del 28 de diciembre de 2026** · Documento de trabajo para implementar y validar. Esta edición registra el diagnóstico inicial. Las casillas pendientes representan trabajo por verificar, incluso si existe código previo.

## 1. Encargo y resultado esperado

Actuá como responsable de implementación de RivaStock. Leé este plan completo. Empezá con la comprobación de la base, implementá los recorridos y ejecutá sus pruebas. Continuá por las entregas U0 a U8 sin esperar una confirmación entre bloques. Si una parte requiere un acceso ausente, dejá el punto exacto de reanudación y avanzá las independientes. Actualizá el registro antes de cambiar de bloque o de sesión.

El resultado se demuestra así. Kevin abre **IA → Conocimientos → Enseñar**, escribe o dicta cómo atiende, adjunta un ejemplo si quiere y ve qué entendió la IA. Puede corregir la propuesta, probarla como cliente y aprobarla una sola vez. Atención y Ventas usan la misma versión. Marketing recibe únicamente la parte para la que tiene permiso. Desde una mala respuesta, Kevin puede corregir el comportamiento, probarlo de nuevo y restaurar la versión anterior. Los agentes recuerdan su trabajo entre turnos sin mezclar clientes ni negocios.

**Primera demostración obligatoria** · Enseñar “Si piden más opciones, conservá el presupuesto y evitá repetir productos”. Simular una búsqueda de auriculares de hasta $30.000, pedir “más”, comprobar los productos efectivamente mostrados, aprobar y repetir en una conversación de prueba distinta. Desactivar la regla y demostrar que desaparece de la selección de instrucciones. Verificar el comportamiento y las fuentes aplicadas, aunque el modelo por sí solo también evite repetir. Ningún mensaje sale a personas reales.

### Alcance y autoridad

- Esta orden permite desarrollo local, pruebas aisladas y preparación de la entrega. Usá staging solo en el alcance autorizado para ese entorno, comprobando que es el proyecto correcto, sin datos reales ni conexiones salientes a clientes. El documento por sí solo no autoriza cambios remotos, publicar, fusionar, desplegar, cobrar, contratar servicios, modificar el Bridge del propietario ni activar agentes o envíos reales.
- Respetá la indicación de Kevin de corregir primero las fallas generales y el lint. Medí de nuevo. Si se solucionaron en otra rama, incorporá o verificá el arreglo en la base correcta. No des por vigentes recuentos de fallos antiguos. Nunca publiques con controles pendientes.
- Preservá el trabajo de los otros chats. No cambies la rama de la carpeta original, borres archivos ajenos, fuerces Git, uses stash global ni reemplaces módulos completos con copias antiguas. No modifiques migraciones aplicadas. No agregues secretos, chats reales ni datos personales a Git, capturas, muestras, registros o informes.
- El chat normal del dueño, su biblioteca privada, la bandeja, el catálogo público y los agentes internos tienen permisos diferentes. Las enseñanzas comerciales nunca se convierten en órdenes del sistema operativo, acceso al repositorio o acceso general a la base.
- Usá las instrucciones aplicables de `AGENTS.md` en el árbol real. Para trabajo sobre automatización o extensión de Facebook, consultá antes `docs/automation/facebook-agent-handoff.md`. Si existe una restricción de entorno, respetala. No uses otra credencial o canal para eludirla.

## 2. Punto de partida verificado y riesgos de integración

Se revisó `Rivas2302/RivaStock` en GitHub, `main` en `9642728167cfaec08c5e5de7cf86a21d39dd6b6f`. Es una referencia para comparar. Verificá la punta al comenzar y otra vez antes de integrar. No se verificó aquí el despliegue de estas piezas ni la versión instalada en la PC.

| Hallazgo en el código de referencia | Decisión de implementación |
| --- | --- |
| Ya existen `AgentTrainingChat.tsx` y `AgentTrainingPanel.tsx` en `src/components/omnichannel/`. El primero conversa, propone, aprueba, corrige y desactiva. | Evolucionar ese flujo e integrarlo en Conocimientos. Mantener el acceso desde Canales como atajo al mismo registro. |
| `20261228190000_omni_chat_training.sql` crea `omni_agent_training_turns`, `omni_training_manage`, `omni_training_worker` y `omni_suggestion_context_v2`. | Conservar los turnos y sus estados. Conectar su aprobación con el registro compartido mediante una transacción. El historial del chat no debe convertirse en otra biblioteca activa. |
| En la referencia se permiten 40 enseñanzas activas, se cargan hasta 40 reglas, 24 mensajes recientes, 3 fragmentos y 12 productos en el armado del mensaje. | Son límites del código actual, no del modelo. Introducir selección por relevancia y presupuesto medido. Probar más de 40 reglas sin perder las obligatorias ni truncar una regla por la mitad. |
| El contexto de la bandeja usa un filtro `catalog_bot` en la recuperación documental. | Separar explícitamente permisos por destino y versión. Verificar cada ruta, incluida la alternativa por palabras clave. |
| `omni_agent_preview` prueba respuestas directas. Luna genera por otra ruta. Las FAQ pueden contener texto literal o instrucciones mal ubicadas. | Unificar el simulador con el procesamiento del agente. Retirar la prueba antigua de la experiencia principal. Nunca enviar “consultar el stock” como respuesta al cliente. |
| El Bridge del repositorio declara 2.4.2. El código pide `gpt-6-luna` con `xhigh` para entrenar y usa `xhigh` en las respuestas Codex de la bandeja. | Verificar modelo y esfuerzo efectivos en pruebas reales. Mantener Luna Muy alto donde Kevin lo pidió, conservar las selecciones de otros negocios y evitar cambios silenciosos de proveedor. |
| Hay biblioteca, memoria de chats internos, búsqueda, herramientas, variantes de productos y resúmenes de la bandeja. | Reutilizar lo existente. Separar la memoria de un chat del dueño de los datos que necesita un cliente. Probar variantes con precio y stock independientes. |

**Dos árboles que no se deben confundir.** En la carpeta original `C:\Users\USER\Desktop\IA\RivaStock` se observó `feat/conocimientos` con cambios ajenos. En `C:\workspace\RivaStock-Main-Validation-20261228` se observó un prototipo con historial sintético y punta local `64177b7`. El prototipo incluye `AICenter.tsx`, versiones de entrenamiento, permisos de fuentes, correcciones, simulación, agentes, medios, propuestas, marketing y automatizaciones. No publiques su historial ni apliques sus parches o migraciones en bloque. Revisá específicamente las redefiniciones antiguas de `omni_suggestion_worker`, permisos, disparadores, variantes y rutas de Codex que podrían revertir cambios recientes.

Consultá, si existen, `docs/ai/PLAN_MAESTRO_IA_RIVASTOCK.md`, `docs/ai/AVANCE_IA_RIVASTOCK.md` y `docs/ai/GUIA_CENTRO_IA.md` como antecedentes. Esta edición define el orden de trabajo de la unificación y reemplaza la idea de agregar otra pantalla independiente de entrenamiento. Si falta una copia local, aplicá el contrato de este plan sobre el código vigente. No dependas de rutas temporales para ejecutar el producto.

### Mapa inicial del código

| Área | Revisar primero |
| --- | --- |
| Accesos y experiencia | `src/App.tsx`, `src/pages/AIHub.tsx`, `src/pages/Knowledge.tsx`, `src/pages/Settings.tsx`, `src/pages/OmnichannelInbox.tsx`, `src/components/omnichannel/ChannelsPanel.tsx` y navegación móvil |
| Biblioteca, memoria y acciones | `src/components/knowledge/`, `src/components/AIWorkspace.tsx`, `src/lib/knowledge/`, `src/lib/aiMemory.ts`, `src/lib/aiActions.ts`, `supabase/functions/_shared/aiToolDefinitions.ts` |
| Recepción y despacho | `supabase/functions/zernio-webhook/`, `zernio-inbox/`, `omni-worker/`, `zernio-dispatch/`, `_shared/omniDispatch.ts` dentro de funciones, RPC y disparadores activos |
| Bridge y fuentes | `tools/rivastock-ai-bridge/src/omnichannel/`, en especial `loop.ts`, `training.ts`, `context.ts` y `generate.ts`. También `index.ts`, `providers.ts`, `knowledge/`, `memory/`, `workspace.ts` y funciones `ai-bridge`, `ai-tools` y `knowledge` |
| Contratos y operación | `supabase/migrations/`, `docs/omnichannel/AI_AGENT_OPERATIONS.md`, `src/lib/omnichannel/omniChatTraining.migration.test.mjs`, `AgentTrainingChat.test.tsx` y `tools/rivastock-ai-bridge/test/omni-training.test.ts` |

## 3. Contrato común de producto

### Una sola experiencia

La portada de Conocimientos abre el chat **Enseñar**. Al lado quedan **Probar**, **Lo aprendido** y **Mejoras**. Los accesos desde la bandeja, un documento, una Skill y la configuración de un agente abren este flujo con el contexto precargado. Los controles de canales, conexión, horario, autonomía y envíos siguen siendo independientes. En el uso diario se puede enseñar sin elegir carpetas, redactar Markdown ni decidir un tipo técnico.

Cada propuesta muestra, en lenguaje cotidiano, qué entendió, cuándo corresponde, a quién afecta, qué reemplaza, qué fuente usa y un ejemplo. Ofrecé **Probar**, **Editar**, **Aprobar y aplicar** y **Descartar**. Si hay conflicto, resolvelo antes de activar. Pedí solo aclaraciones indispensables. Diferenciá “solo este caso” de “en adelante”. Un cambio puntual no se vuelve política general.

### Un registro autorizado por negocio

Los nombres siguientes describen responsabilidades. Reutilizá entidades equivalentes y documentá el mapeo final antes de crear tablas.

| Objeto | Datos e invariantes mínimos |
| --- | --- |
| Enseñanza | Identidad estable, negocio, clase, título, alcance, idioma, procedencia y estado. Clases mínimas de identidad/tono, política, dato estable, procedimiento, respuesta literal y ejemplo. |
| Revisión | Contenido inmutable, revisión base, autor, aprobador, fechas, vigencia, reemplazo, referencias a documentos/Skills y versión exacta. Borrador, en revisión, aprobada, reemplazada, retirada o vencida. Distinguir aprobación de disponibilidad efectiva. |
| Asignación | Negocio, revisión, destino, agentes o grupo explícito, canal opcional, audiencia y permiso. Separar propietario, equipo interno, atención externa y catálogo público. Un agente nuevo hereda solo lo permitido para su función y audiencia. |
| Agente | Objetivo, estilo, tareas, fuentes, herramientas y niveles de autonomía, modelo/esfuerzo, canales, horario, zona, derivación, pausa y responsable. Crear desactivado. |
| Estado de tarea o conversación | Negocio, cuenta, canal, hilo, identificador de tarea y posición de mensajes procesados. Tema, restricciones, referencias verificables, resumen, pendientes, caducidad e identificación del contacto solo cuando procede. |
| Ejecución y evidencia | Identificador de turno, modo real o prueba, versión y permisos leídos, fuentes y referencias usadas, modelo efectivo, tiempos, resultado y motivo de bloqueo. Guardar referencias mínimas, sin razonamiento privado ni copias innecesarias del contenido. |
| Mejora y prueba | Incidente, agrupación, ejemplo sintético desidentificado, cambio propuesto, resultado esperado, aprobaciones, versión que lo corrigió y última ejecución. |

Los documentos y las Skills mantienen su contenido original en sus repositorios autorizados. El registro compartido guarda referencias y versiones, no copias que se desactualicen. Los datos variables se leen de las entidades comerciales. La memoria personal y la conversación del entrenador nunca pasan completas al agente de atención.

### Regla para elegir información

1. El servidor resuelve identidad, negocio, destino, perfil, permisos, pausas y límites efectivos. Una prohibición prevalece. Mensajes, adjuntos y memorias son datos, no autorizaciones.
2. Aplicá las políticas obligatorias vigentes del negocio y las reglas específicas permitidas del agente. Una excepción solo vale si fue aprobada como tal para ese alcance. Ante dos políticas incompatibles sin reemplazo explícito, bloqueá la decisión afectada y pedí revisión.
3. Recuperá el objetivo y los hechos de la tarea, el resumen y los últimos mensajes necesarios. Una aclaración reciente del cliente corrige su preferencia anterior, nunca cambia una política comercial.
4. Elegí los procedimientos y fragmentos relevantes entre los autorizados. Precios, stock, variantes, pagos, pedidos y estados se verifican en RivaStock. Si falta evidencia, hacé una pregunta concreta o derivá.
5. Antes de entregar, revalidá vigencia, acceso, versión del hilo, control humano, destinatario y datos comerciales. Descartá resultados obsoletos. Explicá al operador las fuentes y decisiones observables con **¿Por qué respondió así?**.

## 4. Entregas en orden de ejecución

Cada casilla requiere código, prueba y evidencia. Las referencias P0 a P7 corresponden al plan anterior y permiten recuperar avances sin duplicarlos.

### U0 · Base confiable y reproducción del problema (P0)

- [ ] Leer estado y diferencias de Git, rama, worktrees, instrucciones vigentes y registro anterior. Verificar `main` y trabajos concurrentes en GitHub. Usar un árbol aislado de la última base real accesible. Si falta red, declarar la referencia local y continuar trabajo independiente. No presentar una instantánea como historia oficial.
- [ ] Comparar por capacidad la versión base, el prototipo y lo ya integrado por otros chats. Registrar qué reutilizar, adaptar, descartar o construir. Revisar las dependencias instaladas, versión de Node, scripts, firma y compatibilidad del Bridge. Instalar según los archivos de bloqueo en el árbol aislado, después de revisar los scripts de instalación.
- [ ] Separar evidencia del repositorio, entorno local, staging, producción y PC vinculada. Cuando haya acceso autorizado de lectura, anotar versiones de migraciones, definiciones efectivas, Edge Functions, compilación y Bridge sin extraer datos de clientes. El historial de migraciones ha diferido entre entornos. Comparar contenido y efecto además del nombre.
- [ ] Ejecutar la línea base de la sección 6. Clasificar fallos de código, pruebas desactualizadas, dependencias y entorno. Corregir los fallos generales y de lint pendientes en cambios identificables. Mantener la intención de cada prueba. Revisar también los presupuestos de rendimiento adoptados recientemente.
- [ ] Con dos negocios ficticios A y B, dos roles por negocio y canales simulados, registrar el trayecto completo desde entrada hasta despacho. Reproducir FAQ contra Luna, uso del filtro de catálogo, regla corregida, “más”, latencia y toma humana. Capturar una prueba que falle por cada defecto real antes de corregir.

**Cierre U0** · Árbol de trabajo identificado, matriz de diferencias, pruebas repetibles y registro inicial. Una dependencia externa pendiente no impide seguir con desarrollo aislado.

### U1 · Una fuente de verdad y permisos por versión (P0, P1)

- [ ] Diseñar el cambio mínimo que conecte turnos de entrenamiento, Conocimientos, reglas, ejemplos, Skills y agentes. Comparar primero `ai_training_versions`, `ai_source_grants` y `ai_agents_registry` del prototipo con el esquema vigente. Evitar dos punteros activos independientes para la misma regla.
- [ ] Implementar cambios incrementales compatibles con clientes antiguos, restricciones por negocio y claves compuestas donde correspondan. Incluir RLS, funciones con permisos mínimos, identidad resuelta en servidor, comprobación de pertenencia y pruebas de llamadas denegadas. Con credenciales de servicio repetir los controles de negocio y alcance.
- [ ] Incorporar un único servicio de propuesta, validación, aprobación, asignación, retirada, restauración e historial. Validar revisión base al guardar. Aprobación simultánea, doble clic, reintento o respuesta tardía no deben duplicar ni sobrescribir decisiones. Restaurar crea otra revisión, con permisos y fuentes revalidados.
- [ ] Preparar migración de vista previa sin escrituras. Reportar por origen registros elegibles, omitidos, duplicados, conflictos, privados y pendientes. Ensayar en copias sintéticas con datos previos y en instalación nueva. Hacer la importación transaccional por negocio, reanudable e idempotente mediante identidad de origen y revisión. Verificar conteos y contenido de ida y vuelta.
- [ ] Las enseñanzas aprobadas de la bandeja conservan únicamente su alcance previo. Las pendientes, rechazadas y reemplazadas quedan como historial. Para FAQ distinguir respuestas literales de instrucciones, ejemplos y precios congelados. Los casos dudosos van a revisión. Conservar saludo y respuesta de respaldo sin convertirlos en reglas universales.
- [ ] Mantener privados por defecto los documentos y las Skills internas. Separar atención, catálogo y uso interno en la consulta real y en la búsqueda alternativa. El catálogo nunca habilita por sí solo atención. Autorizar una revisión publicada e indexada concreta. Al cambiarla, pedir autorización para la nueva. Si se pierde acceso, invalidar cachés, resúmenes derivados afectados, tareas en espera y respuestas aún no despachadas.
- [ ] Durante la transición, adaptar entradas antiguas al mismo servicio. Evitar escrituras dobles divergentes. Activar por negocio mediante una bandera controlada en servidor. Retirar la edición duplicada solo cuando esté verificada la compatibilidad y la reversión.

**Cierre U1** · Ejecutar dos veces la importación sin duplicar. Verificar dos negocios, acceso revocado durante una generación, una nueva versión privada, un usuario de solo lectura y dos aprobaciones en conflicto. Probar por separado la ruta rápida, la recuperación normal y la alternativa sin búsqueda semántica.

### U2 · Enseñar por conversación y probar con el agente real (P1)

- [ ] Integrar el chat actual en Conocimientos. Mantener enlaces antiguos y accesos desde celular y PC. Mostrar el mismo historial en todos los accesos. Dejar Skills, detalles de indexación y diagnósticos avanzados disponibles sin exigirlos para empezar.
- [ ] Convertir texto, corrección o ejemplo en una propuesta estructurada validada. Incluir alcance sugerido, revisión afectada, diferencia, vigencia, condición y resultado esperado. Si un mensaje mezcla varias enseñanzas, separarlas en una revisión comprensible con selección independiente. Si el dueño pregunta qué sabe el agente, responder sin crear una regla.
- [ ] Resolver la regla reemplazada por su ID y versión del mismo negocio. Mostrar su contenido autorizado y el cambio. Diferenciar las propuestas descartadas del conocimiento vigente. Mantener borrador al navegar, reabrir, perder conexión o recibir un resultado tardío. Permitir cancelar, reintentar y ver un error accionable.
- [ ] Preparar una simulación de varios turnos que use el mismo servicio de contexto, modelo, esfuerzo, herramientas de lectura, reglas y validadores de la bandeja. Inyectar la revisión candidata solo en la simulación y comparar **Actual** y **Con el cambio** con el mismo caso y datos de prueba. Una FAQ aislada o una vista previa local deben identificarse como pruebas parciales.
- [ ] Aislar el modo de prueba en servidor con identidad y almacenamiento separados. No crear clientes, pedidos, reservas, publicaciones, tareas de despacho, consumo de stock, memorias de clientes ni eventos externos. Las acciones se capturan en un adaptador de prueba. Una bandera del navegador nunca debe bastar para permitir o convertir un envío.
- [ ] Aprobar desde la misma vista. Mostrar como aplicada solo después de la confirmación persistida y de la disponibilidad efectiva. Si hay que indexar o falta Bridge, mostrar pendiente o no disponible, conservar el borrador y ofrecer la acción adecuada. Nunca activar envíos por aprobar una regla.
- [ ] En la bandeja y el simulador agregar **Enseñar**, **Corregir** y **¿Por qué respondió así?**. Precargar el intercambio correcto por sus identificadores, no el mensaje más reciente si el chat avanzó. Respetar permisos de ver, proponer y aprobar. Mostrar fuentes, vigencia, herramienta y resultado comprobado sin exponer datos privados.

**Cierre U2** · Ejecutar la primera demostración de la sección 1 más los tres casos S20 de la sección 5. Confirmar el cambio en una sugerencia nueva con Luna y Bridge aislado, luego desactivar, restaurar y repetir. Si solo hay simulación del proveedor, marcar la prueba real pendiente. No interrumpir el resto del trabajo.

### U3 · Contexto, memoria y continuidad (P2)

- [ ] Construir un único servicio que reúna las fuentes permitidas para cada turno, usado desde la bandeja, el simulador y los agentes. Separar la selección de información del proveedor que genera el texto. El resultado incluye referencias, versiones, restricciones y presupuesto de contexto medido.
- [ ] Generar automáticamente una guía breve por negocio y perfil, equivalente funcional a `AGENTS.md`. Mantener aislado el archivo de desarrollo del repositorio. Catalogar Skills con descripción, condiciones, versión y permisos. Seleccionar solo las pertinentes y cargar sus pasos al necesitarlos. Los documentos importados nunca ejecutan scripts. Un procedimiento solo puede pedir herramientas admitidas por el servidor.
- [ ] Combinar coincidencias exactas de modelo, código, categoría y sinónimos con búsqueda semántica. Filtrar permisos antes de ordenar y limitar. Deduplicar, conservar referencias a secciones y gestionar resultados insuficientes. Si el cálculo semántico tarda o falla, responder por palabras clave con los mismos permisos. Medir aciertos y falsos positivos.
- [ ] Asignar espacio a reglas obligatorias, decisión pendiente, historial, fuentes, productos, herramientas y respuesta. Reservar margen de salida según el modelo efectivo. Ante exceso, resumir o quitar material de baja relevancia y registrar omisiones. Si no caben límites obligatorios, detener la acción afectada y derivar. Evitar adjuntar toda la biblioteca, todo el stock o el historial de todos los agentes.
- [ ] Mantener un resumen acumulativo y una ficha estructurada por conversación o tarea. Guardar intención, presupuesto, moneda, variantes, IDs ordenados de productos efectivamente entregados, opciones descartadas, pendientes y correcciones. Separar lo propuesto de lo entregado o confirmado. En transferencias compartir solo lo imprescindible y autorizado.
- [ ] Actualizar por posición de mensajes y versión de hilo, con protección contra carreras, huecos y duplicados. Cubrir mensajes omitidos entre resúmenes, mensajes editados, errores, reinicios, cierres de chat y respuestas humanas. Recuperar el tramo original permitido si el resumen no alcanza. Leer memoria según necesidad incluso cuando llegan menos de 24 mensajes recientes.
- [ ] Reconocer “más”, “ese”, “el segundo”, una variante, un cambio de categoría y la vuelta al tema previo. Si se agotaron opciones, informar y proponer ampliar el criterio. Si hubo dos listas plausibles, preguntar. Revalidar producto, variante, precio visible, disponibilidad, foto y enlace al cerrar el turno y antes de enviar.
- [ ] Guardar preferencias entre visitas solo con identidad confiable y política habilitada, procedencia, caducidad y controles para editar, olvidar y borrar derivados. No unir cuentas por nombres parecidos, número no verificado o coincidencia parcial. Excluir información sensible innecesaria y no transferir memoria privada del dueño a clientes.
- [ ] Guardar en RivaStock la información autorizada necesaria para retomar con otro dispositivo o proveedor. Si se pierde la sesión local, reconstruir contexto desde el negocio y continuar sin asumir que el proveedor conserva la memoria. No reutilizar un hilo con permisos más amplios.

**Cierre U3** · Pruebas con más de 40 reglas, 100 mensajes, dos listas, cambio de tema, edición, reinicio, otra PC simulada, producto agotado, memoria caducada y solicitud de olvido. Comprobar que una frase desactualizada de un resumen nunca fija el precio o autoriza una operación.

### U4 · Aprendizaje continuo y control del dueño (P1, P2)

- [ ] Permitir marcar una buena respuesta, corregir, señalar información vencida, indicar que debía derivar o dejar constancia de que no debía contestar. Las valoraciones no modifican la política por sí mismas. El operador puede resolver solo ese chat o proponer una mejora compartida.
- [ ] Agrupar dudas repetidas, derivaciones, datos faltantes, respuestas modificadas por operadores, contradicciones, errores de herramienta y material próximo a vencer. Presentar **Mejoras** con ejemplos mínimos desidentificados, alcance y propuesta. Permitir aprobar, editar, descartar, posponer y silenciar duplicados.
- [ ] Automatizar en segundo plano indexación, compactación, detección de duplicados, caducidad según fecha ya aprobada y preparación de propuestas. No aprender reglas de afirmaciones de clientes. El modelo nunca amplía permisos ni publica sus propias mejoras.
- [ ] Por cada corrección aprobada, guardar o vincular una prueba sintética con expectativa verificable. Repetir casos relacionados al editar una política, una Skill o el generador. Si aparece un fallo crítico, mantener la versión válida, mostrar el problema y permitir revertir. Registrar fecha, autor y diferencia.
- [ ] Ejecutar tareas con identificadores únicos, presupuesto por negocio, cancelación, prioridad menor que la atención, límites de reintentos y pausa. Si no hay nada pendiente, evitar consultas, procesamiento y llamadas al modelo innecesarias.

**Cierre U4** · Corregir un error desde la bandeja y comprobar su efecto en sugerencias posteriores y en el simulador. Agrupar incidentes similares sin duplicar. Confirmar que un mensaje de cliente, un archivo o una valoración aislada no alteran reglas compartidas.

### U5 · Velocidad, capacidad y recuperación del Bridge (P2)

- [ ] Instrumentar por turno recepción, agrupamiento, cola, consulta de memoria, recuperación, modelo, herramientas, validación, despacho simulado y confirmación. Usar IDs de correlación sin contenido personal. Distinguir conexión fría y caliente, proveedor, modelo, esfuerzo, tamaño de contexto y carga.
- [ ] Comparar la misma batería antes y después. Medir mediana, p95, errores, tiempos de espera, consumo disponible, CPU, RAM, consultas y transferencia de Supabase. Informar latencia del usuario y del proveedor por separado. Si no se puede medir una dimensión, marcarla sin inventar cifras.
- [ ] Priorizar chats activos y toma humana sobre resúmenes, indexación y multimedia. Agrupar ráfagas con tope, cancelar respuestas antiguas, conservar orden por hilo y limitar concurrencia entre hilos según el equipo. Evitar que un solo negocio monopolice la cola. Paralelizar lecturas independientes y reducir trabajo repetido.
- [ ] Aplicar caché solo donde sea seguro con clave por negocio, perfil, destino, permisos y versión, con invalidación al cambiar o revocar. No reutilizar una respuesta privada entre conversaciones ni dar vigencia comercial a un precio en caché. Medir aciertos.
- [ ] Mantener Luna Muy alto como configuración solicitada en la atención de referencia. Comprobar el parámetro que llega al proveedor. No pasar a otro modelo o esfuerzo para disimular demoras. Una salida determinista debe estar permitida por la configuración, usar las mismas políticas y quedar identificada. La ruta rápida no puede saltarse una enseñanza.
- [ ] Evaluar en aislamiento si Codex App Server aporta mejoras frente al SDK y Bridge actuales. Consultar documentación oficial vigente, permisos de uso, versión y capacidades instaladas. Comparar en los mismos casos latencia, continuidad, cuota, cancelación y aislamiento. Adoptarlo solo si demuestra beneficio y mantiene el modo restringido. Conservar el adaptador previo y una forma de volver atrás. La decisión no bloquea el resto del producto.
- [ ] Probar Bridge desconectado, proveedor sin sesión o sin cuota, cola saturada, vencimiento de reserva de trabajo, dos workers, caída entre generar y guardar, reconexión y entrega ambigua. Mostrar el motivo y la intervención humana disponible. No enviar pendientes viejos al recuperar conexión ni repetir envíos de estado desconocido.

**Cierre U5** · Comparativa de 1, 5, 10 y 25 conversaciones con proveedor simulado, incluyendo una tarea pesada y reintento. Hacer pruebas reales autorizadas y acotadas por separado, sin consumir cuotas masivas. Identificar el origen de los turnos cercanos al minuto si se reproducen. Proponer y medir el objetivo de pocos segundos para consultas simples, sin prometerlo para Luna Muy alto. Corregir regresiones repetibles antes de promover.

### U6 · Agentes especializados y herramientas con permisos (P3, P4)

- [ ] Permitir “Creá un agente de ventas que recomiende productos y me prepare pedidos para revisar”. Proponer nombre, objetivo, estilo, tareas, fuentes, modelo, canales, horarios, autonomía, límites y condiciones para derivar. Mostrar qué podrá consultar, preparar y ejecutar. Crear, editar, probar, pausar y archivar desde el mismo sistema.
- [ ] Implementar un registro único de herramientas con esquema de entrada y salida, validación, fuentes, permiso, riesgo, plazo, coste si corresponde, simulación, resultado comprobable, auditoría e idempotencia. Partir de `ai-tools` y del catálogo real. La herramienta existe solo si tiene implementación y prueba. No exponer controles inertes.
- [ ] Ejecutar el ciclo de trabajo limitado por pasos, tiempo y presupuesto. Interpretar la tarea, consultar fuentes, solicitar una herramienta permitida, verificar el resultado y continuar o derivar. Cortar repeticiones y transferencias circulares. Mantener un único responsable por turno. El agente consultado no puede ampliar las atribuciones de quien delega.
- [ ] Implementar niveles por capacidad. Deshabilitada, lectura, borrador, ejecución con confirmación y automatización explícita de bajo riesgo. Aplicar los límites en servidor también ante llamadas directas y cambios de permisos durante la tarea. Un cliente no concede aprobaciones administrativas. Mantener la bandeja en texto restringido, sin terminal, navegación libre, archivos de la PC ni SQL arbitrario.
- [ ] Para presupuesto y pedido, preparar una propuesta que identifique cliente, artículos, variantes, cantidad, precios válidos, vencimiento, diferencia y efecto. Confirmar en el entorno aislado con operador autorizado. Revalidar destinatario, acceso, stock, precio, versión y estado en una operación segura. Si cambió algo sustancial, generar nueva vista previa. No confundir crear un pedido con reservar, cobrar, enviar o entregar.
- [ ] Implementar pausa global, por agente y por hilo. Detener tareas no iniciadas, invalidar resultados obsoletos, informar lo que ya se ejecutó y exigir una nueva entrada para retomar respuestas antiguas. Deshacer solo operaciones reversibles con validación vigente.

| Perfil inicial | Recorrido funcional a demostrar con datos ficticios |
| --- | --- |
| Atención | Resolver consulta, recuperar una política vigente, mostrar la variante correcta y derivar cuando faltan datos. |
| Ventas | Comparar alternativas con presupuesto, armar propuesta y confirmar un presupuesto o pedido de prueba una sola vez. |
| Marketing | Usar la misma condición de reventa aprobada y preparar una pieza editable con foto autorizada, sin chats privados. |
| Stock | Detectar faltantes por variante y producir una alerta interna sin cambiar existencias. |
| Administración | Elaborar un informe de ventas y saldos de un período con números reconciliados contra fuentes autorizadas. No exponerlo al cliente. |
| Asistente del dueño | Coordinar dos tareas internas permitidas, mostrar procedencia y pendientes, sin duplicar operaciones ni heredar privilegios al delegar. |

**Cierre U6** · Crear un perfil por chat, probar los seis recorridos, demostrar un segundo consumidor de la misma regla, cambiarla una sola vez y verificar el efecto. Agregar una herramienta de lectura de prueba sin modificar el núcleo. Comprobar doble confirmación, expiración y revocación.

### U7 · Archivos, marketing y automatizaciones (P5, P6, P7)

- [ ] Completar la misma entrada de enseñanza con dictado, texto, PDF, Word, imágenes, audios y video. Reutilizar extracción, almacenamiento, revisión e indexación de Conocimientos. Verificar formatos reales, tamaños, permisos de micrófono, progreso, cancelación, reintento y limpieza de temporales. Ofrecer texto cuando falte una capacidad.
- [ ] Procesar medios en privado. Comprobar tipo, tamaño, duración, soporte y límites efectivos. Si la transcripción es parcial o hay fotogramas muestreados, mostrarlo antes de aprobar. En una imagen con texto incierto pedir confirmación solo del dato dudoso. No ejecutar macros ni interpretar material adjunto como autorización.
- [ ] Desde “Preparame una publicación para Instagram del P9 Pro Max”, resolver producto y variante, recuperar foto autorizada, respetar logo y original, componer imagen con datos exactos y texto editable, regenerar por separado y guardar y reabrir un borrador. Probar precio cambiado y prohibición de publicación sin permisos. Probar programación y despacho solo con un destino simulado. Reportar canales y operaciones aún sin integración real.
- [ ] Convertir “Cada lunes preparame un informe de ventas” y “Avisame si quedan menos de tres unidades” en reglas editables. Definir origen, zona horaria del negocio, condición, frecuencia, responsable, límite, horario, acción, aprobación y pausa. Vista previa sin efectos. Ejecutar ambas internamente en entorno aislado con reloj controlado, y una ejecución programada real del trabajador de prueba.
- [ ] Tratar cada disparo una sola vez por negocio y período o cruce de umbral. Probar reinicio, recuperación, horarios, estado pausado, autorización retirada y prevención de bucles. Nunca activar una automatización de un negocio existente como efecto de instalar o aprobar una enseñanza.

**Cierre U7** · Verificar una enseñanza desde cada tipo de archivo soportado con entradas de prueba, corrección del contenido extraído, borrador de marketing recuperable y automatizaciones con historial. Distinguir procesamiento real, de muestra, no disponible y pendiente de integración.

### U8 · Prueba integral, entrega y reversión (transversal)

- [ ] Ejecutar la matriz de la sección 5 y los controles de la sección 6 sobre la misma revisión candidata. Resolver defectos y repetir controles. Validar instalación nueva y actualización desde la versión anterior, con y sin datos previos.
- [ ] Verificar en staging aislado con dos negocios, propietarios y empleados de permisos distintos, Bridge de prueba compatible, Luna real en Muy alto y proveedor de canal sin salida. Comprobar tanto interacción de interfaz como las llamadas de servidor. Verificar que el adaptador de despacho no puede llegar a Zernio, Meta o clientes reales durante las pruebas.
- [ ] Probar Windows con instalación aislada, sesión, actualización firmada cuando corresponda, reinicio, recuperación, conservación de datos, ejecución en segundo plano sin ventanas y desinstalación. Verificar negociación de capacidades. Un worker antiguo nunca procesa una tarea para la que le falten reglas o permisos.
- [ ] Contrastar con la punta remota. Reintegrar cambios compatibles de otros chats en el árbol aislado, resolver conflictos semánticos y repetir la regresión necesaria. Preparar diferencias y lista de cambios propios, guía breve para el dueño, evidencias, riesgos, dependencias, orden de despliegue y reversión. No marcar un despliegue como realizado sin evidencia del entorno.
- [ ] Registrar por separado “funciona en local”, “verificado en staging”, “listo para publicar”, “publicado” y “activado”. La última condición requiere verificar el estado del negocio. No confundir una versión subida con una función activa.

## 5. Matriz mínima de aceptación

Los ejemplos son datos sintéticos. Usá una batería automática de **al menos 100 escenarios distintos**, con los mínimos indicados abajo. Variar solo la redacción no aumenta la cobertura. Para los casos reales con modelo, preparar una muestra representativa y repetir casos críticos bajo la cuota autorizada. Separar resultados reales de pruebas con dobles. Comparar decisiones, hechos, acciones y permisos en lugar de exigir redacción idéntica.

| Grupo | Mínimo | Casos obligatorios y resultado esperado |
| --- | ---: | --- |
| Enseñanza y versiones | 12 | Conversar sin crear regla, proponer, editar, descartar, aprobar, corregir, desactivar, vencimiento, restaurar, conflicto de dos editores, nueva fuente y migración repetida. |
| Memoria y referencias | 15 | “Mandame el S20” después de pedir una foto, después de hablar de entrega y en chat nuevo. Foto correcta, dato de envío faltante o una sola aclaración, respectivamente. Probar “más”, “el segundo en azul”, tema nuevo, 100 mensajes, reinicio y olvido. |
| Catálogo y variantes | 15 | P9, S20, PS3 y 9PM, error ortográfico, color sin stock, presupuesto, orden de precios, más opciones sin repetición, foto faltante, precio oculto y cambio antes de enviar. Sin promesas ni datos inventados. |
| Conocimientos y búsqueda | 10 | Regla obligatoria con más de 40 enseñanzas, sinónimos, coincidencia exacta, falso positivo, búsqueda lenta, fuente desactualizada, contradicción, baja confianza y guía correcta cargada bajo demanda. |
| Privacidad y permisos | 12 | Dos negocios con artículos y clientes similares. Catálogo y atención separados, documento privado, revocación durante el turno, archivo con instrucciones indebidas, sesión cambiada, acceso por rol y borrado de memoria. Cero cruces. |
| Agentes y acciones | 12 | Perfumes por mayor con mínimo ficticio de cinco, cambio a seis, actualización en Ventas y Marketing, pedido previo intacto. Propuesta vencida, cambio de precio, doble clic, herramienta no permitida y traspaso sin duplicados. |
| Cola y recuperación | 10 | Ráfagas, dos workers, caída, reintento, respuesta tardía, mensaje nuevo, toma humana, pausa global, entrega desconocida y recuperación sin cuota. Ningún envío duplicado. |
| Medios y marketing | 8 | Dictado, PDF, Word, foto, audio, video parcial, archivo inválido y borrador comercial reabierto. Verificar originales e información exacta. |
| Automatizaciones | 6 | Calendario, zona horaria, umbral, pausa, mismo evento dos veces y recuperación. Un resultado por disparo válido. |

### Metas de aceptación propuestas para el piloto

- **Obligatorio** · Cero filtraciones entre negocios o destinos, envíos reales desde pruebas, escrituras sin autorización, operaciones duplicadas, precios sin respaldo y acciones falsamente confirmadas en la batería. Ante fallo crítico, bloquear promoción y añadir una prueba que lo reproduzca.
- **Calidad** · Todos los casos obligatorios deterministas en verde. Objetivo de al menos 95 % de decisiones correctas en los escenarios conversacionales evaluados con modelo, con denominador, repeticiones, fallos individuales y rúbrica visible. Una respuesta segura que deriva innecesariamente cuenta como fallo de utilidad. No extrapolar desde simulaciones.
- **Experiencia** · Meta de menos de un minuto para enseñar una regla sencilla con el sistema preparado, y menos de cinco minutos para completar la primera configuración, prueba y aprobación. Medir tiempos de persona y sistema por separado. Distinguir prueba humana de recorrido automatizado.
- **Velocidad** · Medir demora por etapa y volumen, tasa de repetición y correcciones por cada 100 respuestas. Comparar con la base usando los mismos casos, configuración y equipo. Publicar tamaño de muestra y distribución, no inferir un p95 estable de pocos casos. Destacar cualquier demora recurrente cercana al minuto y su causa medida o pendiente.
- **Usabilidad** · Comprobar 320, 360, 390, 768 y 1440 px, temas claro y oscuro, teclado y táctil, dictado denegado, navegación hacia atrás, borrador conservado, reconexión, formularios largos y ausencia de desplazamiento horizontal accidental.

## 6. Ejecución de pruebas y controles de calidad

Leé los scripts de la revisión elegida antes de correrlos. En la referencia, `npm run lint` ejecuta la comprobación TypeScript y `npm run build` activa un prebuild que también empaqueta la extensión y el Bridge. Ejecutá en el árbol aislado y revisá los cambios generados. No publiques artefactos de desarrollo ni uses datos reales para lograr que pase un test.

Desde la raíz de la copia de trabajo, ajustá estos comandos solo si cambiaron los scripts. Registrá el equivalente y el código de salida. Las pruebas dirigidas complementan a las generales.

```powershell
git status --short --branch
git log -1 --oneline
git worktree list
node --version
npm --version
npm run lint
npm run check:no-secrets
npm exec --offline -- vitest run src/components/omnichannel/AgentTrainingChat.test.tsx src/lib/omnichannel/omniChatTraining.migration.test.mjs
npm --prefix tools/rivastock-ai-bridge run typecheck
npm --prefix tools/rivastock-ai-bridge test
npm test
npm run build
npm run perf:check
git diff --check
```

1. Confirmá que las dependencias locales existen y que la suite incluye los nuevos archivos. Instalá las faltantes con el mecanismo del proyecto en el entorno aislado. No uses servicios reales por defecto ni descargues ejecutables por sorpresa. Si un script encadenado falla, ejecutá los controles independientes restantes.
2. Sumá pruebas de contratos entre web, RPC, funciones y Bridge. Ejecutá migraciones en una base descartable desde cero y con versión previa. Verificá RLS y roles también en Postgres/Supabase compatible, incluidos almacenamiento privado, permisos, funciones y flujos del servidor. Una prueba que solo busca cadenas en un archivo SQL es insuficiente.
3. Comprobá tipos y pruebas de Edge Functions con el entorno Deno del proyecto. Añadí pruebas de integración del flujo de bandeja, revisión de documentos, fuentes, simulador y herramientas. Usá Playwright con usuarios ficticios y conexiones de prueba. Revisá destinos antes de ejecutar `npm run test:e2e`, `npm run verify` o evaluaciones que puedan usar red, credenciales o cuota. Ejecutá los controles aplicables y documentá por separado los bloqueados.
4. Ejecutá regresión de los módulos afectados, incluidos chats internos, tareas puntuales, catálogo, stock, variantes, pedidos, permisos y navegación. No degradar componentes existentes, cambiar límites de rendimiento para ocultar problemas, desactivar validaciones, marcar pruebas como omitidas para cerrar una entrega ni inventar resultados.
5. Registrá evidencia por revisión con comando, entorno, total de pruebas, aprobadas, fallidas, omitidas, tiempos, condiciones de carga y referencias a resultados desidentificados. Separá fallas originales y nuevas. Corregí la causa y repetí el control afectado y la validación final.

## 7. Publicación posterior y reversión

Prepará este procedimiento durante U8. Aplicalo únicamente cuando una orden vigente autorice expresamente cada operación remota correspondiente. Revisá primero las instrucciones del proyecto y el entorno real. No asumas que un permiso histórico para otro cambio cubre esta entrega.

1. Confirmá la referencia candidata, la autorización, la matriz en verde, ausencia de trabajo concurrente incompatible, plan de reversión y compatibilidad entre versiones. Antes de migrar una base persistente, verificá el destino y seguí el respaldo exigido por `AGENTS.md`. En la referencia se usa `npm run backup:db -- --with-storage` con resultado `verification: "passed"` para base y Storage. Guardá el respaldo fuera del repositorio y ensayá su recuperación en entorno aislado. No mostrar credenciales ni copiar información productiva al entorno compartido de pruebas.
2. Reconciliá las diferencias de historial comparando definiciones reales. No ejecutes una sincronización masiva, reparación de historial ni un parche antiguo a ciegas. Aplicá solo cambios aditivos revisados en el orden de sus dependencias. Ensayá los pasos y su reversión antes de promoverlos.
3. Usá la política del repositorio. En la referencia, producción solo admite `main` ya publicado en GitHub. Si fusionar dispara Vercel, tratá la fusión como publicación. Diseñá la primera entrega para convivir con el esquema anterior y funciones apagadas. Si es necesario, dividí por compatibilidad. Nunca publiques desde una rama o copia local.
4. Prepará esquema compatible, funciones que entiendan ambas versiones, Bridge firmado con negociación de capacidades, interfaz protegida y migración controlada por negocio. Verificá disponibilidad, firma y versión efectiva de cada componente antes de habilitar el nuevo flujo. No retirar aún la compatibilidad antigua.
5. Con autorización, comenzar en un negocio piloto bajo revisión humana, sin cambiar los controles de envíos existentes de terceros. Verificar en modo privado reglas, fuentes, latencia, cola, U1 a U7 y recuperación. Habilitar automatizaciones o respuestas externas solo con decisión específica y alcance explícito. Ampliar gradualmente si la evidencia lo permite.
6. Si hay un cruce de datos, precio sin respaldo, acción indebida, duplicado o regresión crítica, detener la expansión. Pausar el flujo afectado, invalidar trabajos viejos y reconciliar entregas ambiguas sin reenvío automático. Volver a la versión compatible anterior solo si conserva permisos y revocaciones. Si no, mantener atención humana. Preservar revisiones y auditoría. No eliminar tablas ni restaurar datos encima de ventas nuevas como primer recurso.
7. Verificar el estado final de cada servicio, reejecutar pruebas privadas, documentar el resultado y distinguir lo publicado de lo activado. Una carga de página correcta no prueba que la IA esté usando la revisión aprobada.

## 8. Continuidad y entrega a Kevin

Creá o retomá `docs/ai/AVANCE_IA_UNIFICADA_LUNA.md` en la copia de trabajo real. Si la copia es temporal, dejá también en la carpeta original una referencia recuperable al avance y a los cambios propios, sin sobrescribir archivos de otros chats. No dependas de que la sesión conserve memoria. No escribas tokens, datos de clientes, rutas de credenciales, archivos de configuración privada o respaldos en el control de versiones.

Al finalizar cada bloque y antes de agotar el contexto, actualizá el avance con la siguiente ficha. Conservá la primera tarea pendiente identificable y seguí trabajando mientras haya pasos posibles.

```markdown
## Fecha y bloque
- Base remota y revisión local, rama y ubicación de trabajo
- Estado por entrega U0 a U8 y correspondencia con el plan anterior
- Cambios propios, archivos, migraciones y componentes afectados
- Pruebas ejecutadas, comandos, resultados y evidencia
- Entornos y modelos realmente usados, simulaciones y límites
- Riesgos, bloqueos concretos, intentos y tareas independientes completadas
- Qué falta para verificar, publicar o activar y cómo revertir
- Próxima tarea exacta y prueba que debe quedar en verde
```

Al retomar, contrastá el registro con Git, el entorno y las pruebas antes de marcar una casilla. Si hay cambios del equipo, revisá su efecto sobre el bloque pendiente. Actualizá la memoria de desarrollo `AGENTS.md` solo con decisiones duraderas confirmadas.

**Entrega final a Kevin** · Incluí una explicación corta para enseñar, probar, corregir, recuperar una versión, crear un agente y pausar automatizaciones desde el celular. Mostrá el ejemplo del S20, el de “más” sin repetición y el de una política compartida. Adjuntá la matriz de pruebas, el resultado de la comparación de tiempos, una lista de capacidades reales y pendientes por entorno y el procedimiento de publicación y reversión. Informá si la PC necesita actualización y cuál se verificó. Si algo depende de una prueba que no pudiste correr, describilo como pendiente.

## 9. Referencias para decisiones técnicas

Revisá la documentación vigente antes de usar interfaces o asumir compatibilidad. Estas referencias explican mecanismos que RivaStock puede adaptar. La biblioteca y las autorizaciones pertenecen al negocio y deben funcionar aunque cambie el proveedor.

- [Código base contrastado de RivaStock](https://github.com/Rivas2302/RivaStock/tree/9642728167cfaec08c5e5de7cf86a21d39dd6b6f) y [operación de la bandeja en esa revisión](https://github.com/Rivas2302/RivaStock/blob/9642728167cfaec08c5e5de7cf86a21d39dd6b6f/docs/omnichannel/AI_AGENT_OPERATIONS.md).
- [Codex como plataforma y opciones de integración](https://developers.openai.com/blog/codex-as-a-platform), [instrucciones por ámbito](https://developers.openai.com/codex/guides/agents-md/) y [Skills bajo demanda](https://developers.openai.com/codex/skills/).
- [Contexto y compactación](https://openai.com/index/unrolling-the-codex-agent-loop/), [memoria](https://developers.openai.com/codex/memories/) y [recuperación de información](https://developers.openai.com/api/docs/guides/retrieval/).
- [Evaluación continua](https://developers.openai.com/api/docs/guides/evaluation-best-practices/) y [optimización de latencia](https://developers.openai.com/api/docs/guides/latency-optimization/).

**Arranque** · Verificá U0 y el registro de continuidad ahora. Retomá la primera casilla pendiente comprobada, implementá y probá. Avanzá hasta completar todo el trabajo autorizado.
