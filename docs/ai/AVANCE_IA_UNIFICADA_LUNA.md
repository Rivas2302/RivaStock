# Continuidad de IA unificada

## Certificación Windows dirigida · 30/12/2026

La ejecución [52826191966](https://github.com/Rivas2302/RivaStock/actions/runs/52826191966) aprobó el ciclo del Bridge sobre `8d5bc88` en Windows hospedado. Incluyó instalación de la versión anterior, fallo de inicio y reversión, actualización firmada, reinicio, desinstalación conservando estado y limpieza. La clave fue efímera de prueba y el transporte fue local. El fallo de IPC corregido solo afecta la salida tras un inicio fallido.

Astra verificó, según informó el usuario, la actualización incremental de Supabase en `77a21ba` mediante el informe privado `6b014ef6-0ccf-484f-ab5a-61459e7eb106.json`. No se repitieron las baterías aprobadas. El artefacto de distribución requiere verificación contra la clave pública autorizada y el respaldo requiere una restauración aislada antes de publicar. Ver [procedimiento](PROCEDIMIENTO_RESPALDO_DESPLIEGUE_LUNA.md).


## Evidencia de actualización aislada · 30/12/2026

Astra verificó, según informó el usuario, la actualización incremental en Supabase aislado del commit `77a21ba`. Referencia privada `6b014ef6-0ccf-484f-ab5a-61459e7eb106.json`. No se repitió la batería ni se inspeccionó el JSON original en esta sesión. La certificación Windows del paquete firmado se registra por separado en el procedimiento de cierre.


## 30/12/2026 · controles operativos de versión

Se consolidó el informe de Astra de `f5a2d5d` comunicado por el usuario y sus 9.770 ms de latencia en un turno. El supervisor real pasó cuatro ensayos locales con paquetes y trabajadores sintéticos. La comparación Git verificó 219 migraciones intactas y 32 adiciones. Pasaron las pruebas del verificador SQL y de rechazo del trabajador sin protocolo. Se preparó el ensayo incremental aislado `--run --version-closure`. Su ejecución local se bloqueó por falta de Docker. El cierre operativo requiere el ensayo real de base y la validación del artefacto Windows firmado. Ver [guía de cierre](CIERRE_PRODUCCION_IA_UNIFICADA_LUNA.md). No se fusionó ni desplegó.


## 2026-12-28 · U0–U8 · desarrollo local y rama independiente

Base remota verificada `9642728167cfaec08c5e5de7cf86a21d39dd6b6f`. Copia de trabajo `/workspace/scratch/32b574fe2d4f/RivaStock`. Rama `feat/ia-unificada-luna` en GitHub. El usuario autorizó subir esta rama y prohibió fusionar con main o desplegar. No se realizaron despliegues ni activaciones.

El árbol exacto del commit local `61988a0` se guardó en GitHub como `ab81bdf0708ecfd40ee25bab966af2950b508e29`, árbol `25b26dac3ed21d4c44d6c727726107355f89984a`. La identidad del commit remoto cambia por sus metadatos. Los siguientes árboles se verificaron antes de actualizar la referencia sin fuerza. La carpeta original Windows y el prototipo citado por el plan no están montados.

| Entrega | Implementación y verificación local | Pendiente |
| --- | --- | --- |
| U0 | Base remota y copia aislada identificadas. Pruebas generales y corrección de expectativas de registro MCP. | Comparación directa con el prototipo y recorrido integrado con dos negocios. |
| U1 | Registro de versiones, permisos por destino y versión, revocación, importación de FAQ y activación optativa. Pruebas SQL aisladas. | Ensayo de instalación y actualización completas con todo el esquema y migración de Skills heredadas. |
| U2 | Chat de enseñanza, propuestas independientes por mensaje, borradores, edición, restauración, simulación comparada y revisión de correcciones. | Validación con Luna real. |
| U3 | Contexto por posición, compactación, invalidación, presupuesto en bytes, referencias y preferencias entre visitas con identidad confirmada y olvido. Skills versionadas y selección por permisos. | Evaluación semántica con modelo real y medición por tokens. |
| U4 | Valoraciones, agrupación por similitud con índice temporal, silencio por grupo y revisión de una regresión vinculada a cada corrección. | Revisión previa de políticas, Skills de atención y modelo de respuestas. Las regresiones relacionadas bloquean la activación si fallan. La batería de CI incluye regresiones del generador. Las comparaciones con herramientas y modelos reales de otros destinos siguen pendientes. |
| U5 | Medición por etapa, prioridad de inferencia y pruebas sintéticas con 1, 5, 10 y 25 conversaciones. Se conserva el adaptador SDK. | Comparación integral con base y proveedor reales, cuotas, transferencia y recuperación del despacho en staging. |
| U6 | Perfiles internos, creación guiada por conversación, permisos de lectura, acciones comerciales confirmadas y delegación de texto con alcance acotado. Pruebas SQL y del Bridge. | Recorridos completos de los seis perfiles y confirmación con modelo real. |
| U7 | Entrada de texto y dictado, extracción de documentos e imágenes, cola privada de audio y video, borradores de marketing y automatizaciones internas. | Validar formatos, modelos locales, imagen final y programador real en entorno autorizado. |
| U8 | Controles generales, contratos del Bridge, pruebas SQL y 111 casos de contratos deterministas en la batería seleccionada. | Matriz completa del plan con resultados integrados, staging, Deno, Windows, interfaz multidispositivo y modelo real. |

## Componentes y límites

Las migraciones aditivas propias llegan hasta `20261228234000_ai_catalog_typo_fallback.sql`. Las pruebas SQL usan PostgreSQL WASM y datos sintéticos, con fixtures separados por capacidad. No demuestran por sí solas instalación completa sobre Supabase. El Bridge declara 2.4.24 y evita generar la rama de comparación cuando repite una regresión. El paquete local de desarrollo carece de firma de actualización y no se instaló en la PC del propietario.

La agrupación usa vectores cuando están disponibles y coincidencia de huella como alternativa. La evidencia temporal vence a los 30 días y se limpia en el despachador. Las correcciones requieren una prueba completada, una expectativa y revisión explícita. Si cambian la propuesta, las reglas, las Skills o el modelo, la revisión deja de ser válida. Las correcciones de políticas repiten automáticamente las pruebas de otras correcciones aprobadas antes de activar la propuesta. Hay un máximo de tres simulaciones activas y 20 repeticiones por negocio en 24 horas. Una prueba pendiente o fallida impide aprobar. Los cambios de Skills de atención y del modelo de respuesta también se preparan y prueban antes de activarse. La revisión incluye la expectativa del dueño y la repetición de correcciones aprobadas. Los cambios de Skills de otros destinos también tienen revisión previa. El código del generador se valida mediante regresiones de CI y revisión de cambios.

## Pruebas y continuidad

Ver `docs/ai/MATRIZ_ACEPTACION_IA_UNIFICADA_LUNA.md`, `docs/ai/VALIDACION_IA_UNIFICADA_LUNA.md`, `docs/ai/benchmark-contexto-local.json` y `docs/ai/benchmark-cola-local.json`. Las pruebas de sockets MCP y la inferencia real requieren un entorno que los permita. No se utilizaron credenciales ni canales reales.

Quedan por completar la validación con modelos y herramientas reales de otros destinos, la equivalencia semántica con búsqueda vectorial y las verificaciones de instalación y recorridos integrados en un entorno descartable autorizado.

## Publicación posterior y reversión

Cualquier despliegue requiere autorización nueva. Verificar la punta de main y los cambios concurrentes, ensayar las migraciones y el Bridge firmado en un entorno aislado, y respaldar base y Storage con verificación según AGENTS.md antes de modificar una base persistente. Preparar esquema y funciones compatibles antes de activar un piloto por negocio.

Ante un cruce de datos, acción indebida o respuesta obsoleta, pausar el flujo afectado y reconciliar las entregas ambiguas. Volver a una versión compatible que mantenga las revocaciones. Conservar revisiones y auditoría. Nunca restaurar una base encima de ventas nuevas.

## Retoma posterior · corregir asociación de precios

La rama se retomó en el árbol de `feat/ia-unificada-luna`. GitHub confirmó como punta `f84e18b7fdc77d317a25a5302728e51db2b2c90b`; su árbol coincide con el código local previo a esta retoma. `main` sigue en `9642728167cfaec08c5e5de7cf86a21d39dd6b6f`.

El usuario reportó que Astra verificó desde Windows 119 pruebas dirigidas, incluidas las cuatro pruebas MCP que no podían iniciar sockets en esta máquina. Es evidencia comunicada por el usuario, no reproducida por este entorno. El hallazgo adicional de Astra sobre `hasSupportedPrices` sí se reprodujo localmente. La validación anterior aceptaba cualquier precio del catálogo en cualquier producto mencionado.

La corrección en `tools/rivastock-ai-bridge/src/omnichannel/answerTurn.ts` relaciona cada importe con el producto o variante más cercano, exige evidencia por nombre, rechaza ambigüedades y conserva el parseo de separadores argentinos e importes decimales. `omnichannel.test.ts` y `unified-contracts.test.ts` incluyen cruces Rosa/Azul, importe sin producto, variante ambigua, precio no publicado y ambos formatos decimales. `answerTurn` también prueba que la respuesta con precios cruzados queda rechazada. El Bridge se versionó como 2.4.14. Esta versión aún no se firmó ni se instaló en Windows.

La inspección de `RivaStock_Staging_AI` confirmó Postgres 17.12 y cero filas en Auth, perfiles, productos, ventas, documentos de Conocimientos y ajustes de omnicanal. No hay ramas de desarrollo Supabase. Su historial termina en una base de 2026-11-22, mientras esta rama necesita 59 migraciones posteriores. No se aplicaron cambios remotos. El conjunto contiene migraciones previas que programan solicitudes a una Edge Function de producción. Aplicar toda la brecha sin una base de prueba reconstituida y revisión de tareas programadas podría alcanzar producción. La prueba real de Supabase sigue bloqueada hasta disponer de una rama/instancia desechable compatible, sin destinos salientes.

La ruta `chromium` del contenedor apunta a `/opt/codex/browsers/chromium`, que no contiene el ejecutable. Playwright no pudo iniciar el navegador y ningún recorrido de interfaz llegó a sus aserciones. Deno, Supabase CLI y Docker tampoco están instalados. La integración local de `CodexLocalProvider` con MCP se intentó usando la sesión del entorno, pero devolvió el error genérico de generación del Bridge. No se certifica Luna real. Estas limitaciones no se cuentan como escenarios de extremo a extremo aprobados.

## Retoma posterior · informe Windows y regresiones P1–P10

Se leyó íntegramente `VALIDACION_WINDOWS_f6f81ce.md`. Astra reporta 126 pruebas dirigidas aprobadas en Windows y describe siete fallos reproducibles de asociación de precios. El total de Windows proviene del informe adjunto. En esta copia se reprodujeron P1–P7 con fixtures sintéticos y se añadieron regresiones también para los controles positivos P8–P10.

La corrección de `answerTurn.ts` cubre el prefijo `ARS`, montos como “30 mil pesos”, importes compartidos entre productos, alias cortos de variantes contextualizados con la pregunta y productos o precios sin evidencia pública. Las diez regresiones P1–P10 comprueban la función de validación y el filtro final de respuesta. El worker confirma una respuesta únicamente cuando el filtro devuelve texto; ante rechazo registra el fallo y no ejecuta `complete`.

En esta sesión pasaron 78 pruebas dirigidas; el resto del Bridge pasó con 328 aprobadas y una omitida por plataforma, excluyendo dos archivos que intentan abrir sockets locales. También pasaron el typecheck del Bridge, `npm run lint`, las 1.591 pruebas Vitest y 20 pruebas Node del repositorio, compilación, revisión de secretos y presupuesto de 33 rutas. La compilación usó URL y clave pública ficticias, sin conexión a Supabase, y empaquetó Bridge 2.4.15 solo localmente. La auditoría completa de dependencias del repositorio y del Bridge quedó en cero avisos.

La suite Bridge completa sigue bloqueada por sockets locales. El proveedor real Luna, navegador ejecutable, Supabase descartable, instalación de Windows desde esta máquina y 100 escenarios E2E integrados siguen pendientes. El informe Windows no se cuenta como aceptación integral. No se modificaron `main`, staging ni producción y no se enviaron mensajes.

La auditoría de dependencias quedó en cero en el repositorio y el Bridge. `npm run test:supabase-s3` se intentó con Deno resuelto por `npx`, pero no pudo descargar `deno.land/std@0.224.0` porque el host rechazó la conexión. No se hizo ninguna solicitud a Supabase. La cobertura SQL local con PostgreSQL WASM sí pasó en los tests del plan.

## 2026-12-29 · Identidad de precios y revisión del informe de Astra

Se leyó completo `VALIDACION_Y_PARCHE_591de3a.md` y se integraron sus 13 discrepancias reportadas y los 25 casos de regresión de precios. Se agregó una prueba del ciclo del worker con transporte e inferencia locales de prueba.

La migración `20261228228000_ai_catalog_price_identity.sql` asocia los productos recuperados con identificadores del mismo negocio y conserva la variante y el precio del catálogo. Cuando un nombre es ambiguo o el ID pertenece a otro negocio, no se publica su precio. El Bridge 2.4.16 pide referencias de precio por ID y resuelve el importe desde el catálogo. Se mantiene la validación adicional de asociación entre nombre, variante e importe. El servidor revalida precio, variante, disponibilidad y visibilidad al aceptar la respuesta y antes de reservar el envío. También cubre la respuesta rápida SQL.

La ejecución local pasó 291 archivos y 1.591 pruebas Vitest, 21 pruebas Node del repositorio y 345 pruebas Bridge, con una omitida por plataforma. Se excluyeron los dos archivos MCP que requieren sockets locales. Pasaron además el typecheck del Bridge, las 33 pruebas dirigidas de precio y flujo y el test SQL específico con PostgreSQL WASM. Las pruebas de flujo usan inferencia y transporte de prueba.

No se desplegaron las migraciones ni la función. Para una futura instalación autorizada hay que coordinar esquema, `omni-worker` y Bridge 2.4.16. La función rechaza reservas de Bridges anteriores al protocolo de catálogo. Debe ensayarse la actualización y la reversión en una instancia descartable antes de habilitarla. El proveedor de mensajería opera fuera de la transacción de base de datos, por lo que todavía existe un intervalo entre la última comprobación y la entrega externa.

Los 100 escenarios integrales continúan pendientes. Persisten la validación con Luna real, Windows, navegador ejecutable, Supabase descartable y la batería MCP local completa. Quedan también la revisión previa de Skills de otros destinos y de cambios de código del generador, y las verificaciones semánticas y de instalación completas. No se modificaron main, producción ni staging compartido. No se enviaron mensajes a clientes.

## 2026-12-29 · Revisión de Skills por destino

La migración `20261228229000_ai_destination_skill_review.sql` extiende la revisión previa a Ventas, Marketing, Stock, Administración y Asistente interno. La interfaz propone cambios mediante el mismo flujo de comparación y aprobación. La API impide guardar o retirar Skills directamente. Se comprueban el permiso de la versión, su revisión y los cambios de configuración durante la prueba. Se repiten las expectativas aprobadas de otras Skills del mismo destino cuando corresponde.

El Bridge 2.4.17 negocia el protocolo de revisión por destino. Un Bridge anterior no puede reservar pruebas de destinos internos. La comparación usa reglas y procedimientos del destino elegido, con datos sintéticos y sin herramientas ni acciones externas. No valida por sí sola el comportamiento de cada perfil de agente con sus herramientas o su modelo específico.

Se amplió el flujo de GitHub Actions para ejecutar validaciones del repositorio y del Bridge en Windows y Linux al subir a esta rama. Su resultado remoto debe registrarse por separado. Los cambios requieren actualizar coordinadamente esquema, `omni-worker` y Bridge 2.4.17 en un futuro entorno autorizado. No se realizó ese despliegue.

Quedan pendientes la revisión previa de cambios de código del generador y las pruebas completas con Luna real, agentes y servicios aislados. La aceptación integral continúa pendiente.

## 2026-12-29 · Evaluación semántica y Windows

El [workflow 26](https://github.com/Rivas2302/RivaStock/actions/runs/52503949006) del commit `16a67a5` terminó correctamente en GitHub. Pasaron aplicación en Linux y Bridge en Windows y Linux. En Windows, el Bridge aprobó 370 pruebas, omitió una y aprobó la prueba adicional del actualizador. No se verificó una instalación interactiva en una PC Windows.

Se incorporó `eval:semantic` con 24 casos sintéticos, hechos y decisiones esperados, criterios críticos y límite de repeticiones. La ejecución real es optativa y no conecta herramientas ni canales. La muestra real de un caso solicitó Luna con esfuerzo muy alto. El proveedor falló antes de obtener una respuesta. El resultado está en `docs/ai/semantic-eval-luna-20261229.json`. Un diagnóstico adicional del SDK no permitió clasificar el fallo. No se obtuvo una tasa de calidad válida.

La siguiente validación de GitHub incluye la aplicación completa en Windows y Linux y una batería explícita de regresiones del generador. Los cambios de código del generador siguen sujetos a revisión de código y pruebas antes de cualquier promoción. La revisión automática de propuestas de código desde la aplicación continúa pendiente.

## 2026-12-29 · Aplicación Windows y navegador

El [workflow 27](https://github.com/Rivas2302/RivaStock/actions/runs/52505154008) del commit `02fbc94` terminó correctamente en Windows y Linux. La aplicación aprobó 1.592 pruebas Vitest y 21 Node en ambos sistemas, además de lint, compilación y controles. El Bridge Windows aprobó 371 pruebas y omitió una, más la prueba del actualizador. Linux aprobó 370 y omitió dos.

Se agregó una batería Playwright aislada para las pantallas de IA y la revisión de Skills en cinco anchos y dos temas. La CI instala Chromium en Windows y Linux y ejecuta la batería con un host Supabase inválido y peticiones interceptadas. También incluye los recorridos existentes de la interfaz de IA en escritorio y emulación móvil. Las respuestas de API del navegador son datos de prueba.

El intento local no inició Chromium porque falta su ejecutable. La ejecución en CI de navegador queda registrada por separado. Los escenarios de aceptación integral siguen pendientes.

## 2026-12-29 · Corrección de sesión en pruebas de navegador

El workflow 28 ejecutó 20 pruebas de revisión de Skills con éxito en Linux. Los recorridos móviles y de escritorio fallaron porque la sesión de prueba no incluía el indicador de contraseña configurada que exige la aplicación. Se completaron los metadatos de esa sesión y se añadieron respuestas CORS para el host inválido. La prueba bloquea cualquier otro host externo. La corrección requiere una nueva ejecución de navegador.

## 2026-12-29 · Catálogo por ID y controles móviles

El workflow 29 confirmó que la sesión corregida permite abrir la aplicación. En iPhone, el aviso de instalación cubría botones y hojas de la bandeja. Se evita el aviso automático en el espacio de IA y se ocultan los avisos de instalación mientras hay un diálogo modal abierto. La instalación manual sigue disponible desde Configuración.

El Bridge 2.4.18 solicita referencias de producto en líneas independientes. El sistema obtiene el nombre y precio de cada ID de producto o variante y rechaza referencias desconocidas, repetidas, mezcladas con texto o con importes escritos por el modelo. Se mantienen las comprobaciones posteriores y la revalidación de catálogo antes del despacho. El flujo requiere el Bridge actualizado.

## 2026-12-29 · Preguntas frecuentes antiguas

El workflow 30 aprobó los recorridos de navegador en Windows y Linux. Se detectó además que la búsqueda unificada podía recibir una respuesta de preguntas frecuentes heredada sin revisión. La migración `20261228230000_ai_unified_catalog_legacy_faq_guard.sql` evita ese uso y deja la consulta a los selectores de enseñanzas y documentos autorizados. El modo anterior conserva sus preguntas frecuentes.

## 2026-12-29 · Tiempos de inferencia

El Bridge 2.4.19 registra el identificador del turno, modelo, esfuerzo, tamaño del contexto y tiempos separados de cola y proveedor. Los registros no incluyen el texto del turno ni del catálogo. Se conservaron mediciones locales de cola y selección de contexto.

La ejecución directa de Luna en este entorno tampoco produjo respuesta. Con un directorio temporal escribible, el proceso informó que el aislamiento del sistema impide crear el socket NETLINK_ROUTE necesario para inicializar la sesión. Se mantuvo el aislamiento. Quedan pendientes la evaluación semántica real, Supabase aislado y la aceptación integral.

## 2026-12-29 · Enseñanza en navegador

Se amplió la batería de navegador con recorridos del chat de enseñanza en escritorio y móvil. Se corrigió el fixture financiero para omitir la migración de IA que depende de tablas ausentes en esa base aislada. Las 18 pruebas financieras pasaron localmente. La ejecución de navegador de los nuevos casos requiere CI.

## 2026-12-29 · Confirmación de acciones

El [workflow 33](https://github.com/Rivas2302/RivaStock/actions/runs/52510866492) terminó con sus seis trabajos aprobados en Windows y Linux. Chromium aprobó 40 pruebas por sistema con servicios interceptados.

Se corrigió la tarjeta de propuestas para retirar los controles al vencer sin recargar la página. Si falla tanto la confirmación como la recarga, se conserva el error original. Se añadieron pruebas de componente y recorridos de navegador en escritorio y móvil para confirmar, cancelar, deshacer, permisos, suspensión y vencimiento. La ejecución de los nuevos recorridos queda pendiente en GitHub. Las operaciones de servidor se verifican por separado con las pruebas SQL locales.

La próxima verificación consiste en revisar el resultado de esos recorridos en Windows y Linux y corregir cualquier fallo antes de registrarlos como aprobados.

## 2026-12-29 · Capacidad del trabajador

El [workflow 34](https://github.com/Rivas2302/RivaStock/actions/runs/52511858683) aprobó los recorridos de navegador en Windows y Linux, con 52 pruebas por sistema y servicios interceptados. Incluye la revisión de acciones.

El análisis de adjuntos entrantes ahora comparte el límite de inferencias con las respuestas. La preparación de enseñanzas y las simulaciones usan la prioridad de fondo. Bridge 2.4.20. Una prueba del ciclo del trabajador reproduce tres análisis simultáneos con un analizador de prueba y comprueba que no excedan dos. Pasaron 52 pruebas dirigidas y el typecheck del Bridge. No se midió la latencia de Luna real.

## 2026-12-29 · Nombres iguales en variantes

Bridge 2.4.21 presenta el atributo y valor de la variante cuando el nombre del producto no contiene ese valor. Cada etiqueta e importe se obtiene del mismo ID y se valida individualmente. Esto permite distinguir variantes con idéntico nombre base. Las respuestas rápidas también usan referencias de catálogo y omiten el importe cuando no está publicado. Se rechazaron etiquetas con saltos de línea, referencias incrustadas o precios.

Las 41 pruebas dirigidas de precios, respuestas rápidas y ciclo del trabajador pasaron localmente. La revisión requiere CI en ambos sistemas. No se instaló el Bridge.

## 2026-12-29 · Privacidad de memoria

Bridge 2.4.22 vuelve a omitir contactos, números, precios y credenciales al leer resúmenes guardados para generar o compactar. También se filtran credenciales identificables en el resultado de compactación. Se probaron entradas sintéticas de resúmenes antiguos y una salida del proveedor de prueba. Pasaron 40 pruebas dirigidas y el typecheck.

## 2026-12-29 · Recuperación de informes programados

El [workflow 36](https://github.com/Rivas2302/RivaStock/actions/runs/52512979236) aprobó los seis trabajos de Windows y Linux. Corresponde al Bridge 2.4.21 y al ajuste de variantes. La revisión 2.4.22 añade el filtrado de resúmenes y requiere su propia CI.

La migración `20261228231000_ai_automation_weekly_recovery.sql` permite recuperar el último informe semanal vencido cuando el programador vuelve a funcionar. Usa la fecha local de la ejecución prevista y no genera informes anteriores a la activación. Una reactivación no vuelve a ejecutar el período ya registrado. La recuperación no acumula semanas anteriores. Las reglas siguen sujetas a permisos y a la disponibilidad del programador.

Las pruebas SQL locales cubren recuperación al día siguiente, duplicados, activación futura y cambios de hora de Nueva York. También pasó la prueba financiera aislada tras actualizar su lista de migraciones excluidas. La nueva migración no se aplicó a ningún servicio remoto.

## 2026-12-29 · Permisos de informes

La migración posterior `20261228232000_ai_automation_sales_permission.sql` vuelve a verificar el módulo Ventas al previsualizar o ejecutar un informe. Si se retira el permiso, el trabajador registra el error y reintenta según su política. Se verificó con PostgreSQL WASM que no se crea el informe sin permiso y que se recupera al restablecerlo.

## 2026-12-29 · Confirmación comercial con PostgreSQL

Se reutilizó la base desechable de pruebas comerciales en los recorridos Playwright de acciones. La tarjeta real solicita la confirmación y la ruta de prueba ejecuta la función SQL de la migración sobre PostgreSQL WASM. Los recorridos comprueban la creación única de un presupuesto y el rechazo de un precio cambiado. La interfaz HTTP y la autenticación siguen interceptadas. Falta ejecutar esta revisión en GitHub y verificar el flujo con Supabase aislado.

## 2026-12-29 · Presupuesto de herramientas

El [workflow 38](https://github.com/Rivas2302/RivaStock/actions/runs/52513847985) aprobó los seis trabajos de Windows y Linux para la revisión anterior al último control de Ventas. La ejecución del flujo de confirmación con PostgreSQL está en el workflow 40.

Bridge 2.4.23 limita las llamadas de herramientas por turno a 24, con cuatro simultáneas y una ventana de 180 segundos. Libera el cupo aunque falle una llamada. La búsqueda semántica del canal tiene un plazo de 1,2 segundos antes de continuar sin vector. Pasaron 53 pruebas dirigidas y el typecheck local. Falta validar esta revisión en CI.

## 2026-12-29 · Vencimiento de enseñanzas

Una propuesta puede aprobarse con fecha y hora opcionales. La interfaz convierte la hora del dispositivo a UTC. La expiración queda vinculada a la revisión aprobada. Las reglas vencidas dejan de incluirse en las respuestas aunque la limpieza programada todavía no haya ocurrido.

La limpieza supersede la enseñanza y reutiliza las invalidaciones existentes para sugerencias y envíos pendientes. Se comprueba el vencimiento antes de reclamar un envío y antes de marcar una sugerencia como lista. La tarea de pg_cron es opcional y las operaciones relevantes también realizan la limpieza al acceder. Los mensajes ya entregados no se pueden retirar.

La prueba PostgreSQL WASM y las pruebas de interfaz dirigidas pasaron. La ejecución en Supabase aislado con pg_cron y la validación de navegador de esta revisión siguen pendientes.

## 2026-12-29 · Entregas de resultado desconocido

La conciliación de imágenes de catálogo exige que la respuesta del proveedor incluya la URL de la imagen correspondiente. Si el catálogo cambió o el proveedor no devuelve evidencia comparable, la entrega permanece incierta para revisión. Se añadieron pruebas del despacho y de la selección de candidatos sin enviar mensajes reales.

El workflow 42 detectó un fallo de carga inicial del navegador en Windows. Se configuró la precarga de las entradas de prueba de Vite y se deshabilitó HMR para esos recorridos. La nueva ejecución de CI debe confirmar el ajuste.

## 2026-12-29 · Errores de escritura y fotos de catálogo

La búsqueda exacta conserva prioridad. Cuando no encuentra resultados, puede corregir una sola palabra alfabética si existe una única corrección compatible en el catálogo del negocio. Los códigos de modelo se mantienen exactos. La búsqueda alternativa se omite en catálogos de más de 5.000 productos elegibles.

La respuesta avisa si faltan fotos o si el comercio no permite compartirlas. La prueba SQL local cubre correcciones ambiguas, códigos, políticas y permisos de imágenes. Falta validar el recorrido completo con servicios reales.

## 2026-12-29 · Políticas y sesiones

Bridge 2.4.24 solicita confirmación del comercio cuando dos fuentes describen plazos explícitos distintos para la misma política y unidad. La detección se limita a formulaciones sin condiciones adicionales. Las contradicciones semánticas más complejas requieren evaluación con el modelo real.

Se agregaron pruebas de cambio de cuenta y cierre de sesión mientras hay consultas de perfil pendientes. La respuesta anterior no restablece el perfil. El [workflow 43](https://github.com/Rivas2302/RivaStock/actions/runs/52517326773) aprobó los seis trabajos de Windows y Linux tras ajustar la carga de fixtures.

## 2026-12-29 · Trabajador y catálogo en PostgreSQL

`npm run test:ai-worker-postgres` conecta el ciclo del Bridge con las funciones y disparadores de identidad del catálogo sobre PostgreSQL WASM. Comprueba una respuesta válida, una variante cruzada rechazada y una modificación de precio antes de completar y antes de despachar. El transporte, la recuperación inicial y Luna son sustitutos de prueba.

El [workflow 44](https://github.com/Rivas2302/RivaStock/actions/runs/52517985906) aprobó los seis trabajos. La revisión posterior incorpora controles de políticas y sesiones. La nueva prueba conjunta y las regresiones dirigidas se verificaron localmente y requieren su propia CI. Los 100 escenarios siguen pendientes de aceptación integral con servicios reales.

El evaluador semántico separa las respuestas del proveedor de los controles deterministas para evitar atribuir a Luna resultados que no generó. El modelo local autenticado de RivaStock sigue sin estar disponible en este entorno.

## 2026-12-29 · Medición de tokens

Bridge 2.4.25 incorpora al registro del turno los contadores que entrega el SDK para entrada, caché, salida y razonamiento. Los contadores ausentes o inválidos se omiten. Las pruebas dirigidas y la compilación de tipos aprobaron con datos de prueba. Falta medir con Luna real.

## 2026-12-29 · Recopilación de evidencia

Se ejecutó el recopilador de referencias de los 100 escenarios. Aprobaron 37 suites con 242 pruebas y se midió la cola sintética. Cinco rutas de navegador o configuración quedan para Playwright en CI. El informe conserva los estados integrales pendientes y la huella del árbol evaluado. Las suites usan un entorno temporal sin credenciales de usuario.

## 2026-12-29 · Suite general reproducible

Se corrigió la dependencia de variables locales de Supabase al iniciar Vitest. La suite completa sin variables externas aprobó 1.608 pruebas Vitest y 24 pruebas Node. Una prueba adicional verifica la configuración sintética. Los seis trabajos del workflow 48 aprobaron. La aceptación integral sigue pendiente de Luna, Supabase aislado y los canales reales.

## 2026-12-29 · Integración del parche de Astra

Se leyó íntegramente `VALIDACION_LUNA_ea58db7.md` y se aplicó su parche sobre la punta `ea58db7`. Los archivos originales coincidieron con sus SHA-256. Se integraron las 44 pruebas y se verificaron los seis recorridos del trabajador con transporte e inferencia de prueba.

La revisión adicional encontró frases como «Hay cinco disponibles del S20» que exponían cantidades sin mencionar stock. Se añadieron controles y regresiones para esas variantes. Bridge 2.4.26. La prueba real se bloqueó por ausencia del directorio autorizado del Bridge y resolución DNS fallida del proveedor. El procedimiento Windows está en `tools/rivastock-ai-bridge/windows/validate-luna.ps1`.

La evidencia de componentes posterior al parche registra 40 suites y 305 pruebas aprobadas sobre el árbol `c6d8c3644d33743f750a75b614b55fc3637c27f1`. Se midió la cola sintética. Los recorridos de navegador tienen su propia ejecución en CI. La aceptación integral sigue pendiente.

## 2026-12-29 · Diagnóstico de formato de Astra

Se integró el parche de `DIAGNOSTICO_LUNA_34e6abc.md` sobre la rama de trabajo. Bridge 2.4.27 acepta texto directo del SDK y conserva la validación de los objetos heredados. Las referencias de catálogo siguen resolviéndose por ID. Se ajustó la validación del mínimo mayorista para aceptar únicamente cantidades respaldadas por una regla vigente y, cuando corresponde, por la consulta actual. El prompt distingue los formatos de Codex y del modelo local, conserva el contexto de foto y entrega y marca presupuestos explícitos en pesos.

Astra informó 6 de 23 respuestas aceptadas originalmente y 23 de 23 tras reprocesar respuestas anteriores. Su batería de memoria informó 41 casos aprobados con almacenamiento temporal. No se dispone aquí de las respuestas originales para repetir ese reprocesamiento. La generación nueva de los 24 casos, la persistencia en Supabase y la aceptación integral siguen pendientes.

Las cinco pruebas nuevas se incorporaron a la batería de regresión. El typecheck y el lint local aprobaron. El preflight posterior al parche terminó con `bridge_home_missing`, sin llamadas al proveedor. Ver `semantic-eval-luna-34e6abc-preflight.json`. La validación Windows se ejecuta en una copia aislada con `tools/rivastock-ai-bridge/windows/validate-luna.ps1 -IncludeMemory`. El script guarda los informes privados fuera del repositorio de forma predeterminada.

No se instaló el Bridge ni se modificó ningún entorno remoto de ejecución. Los 100 escenarios integrales siguen pendientes.

La CI de `e6626a9` aprobó los seis trabajos de aplicación, Bridge y navegador en Windows y Linux. Ver [workflow 52573379395](https://github.com/Rivas2302/RivaStock/actions/runs/52573379395). La aceptación integral y la generación nueva con Luna siguen pendientes.

## 2026-12-29 · Atención V3 y fotos de seguimiento

Se revisó el informe aportado por Kevin con base `e6626a9`. La rama estaba en `63d8533`. El parche de mínimos mayoristas y la instrucción de foto se integraron sobre esa base. Bridge 2.4.28 conserva la validación de reglas vigentes, cantidades y referencias de catálogo.

Se amplió el recorrido de foto. El Bridge usa la oferta inmediatamente anterior para recuperar el producto y conserva la pregunta original para generar la respuesta. Una salida limitada al precio recibe una respuesta segura sobre la foto. Cuando el catálogo confirma que no hay imagen compartible, se evita la llamada al modelo. La migración `20261229000100_omni_photo_offer_followup.sql` permite encolar solo la foto de un ID inequívoco, del mismo negocio, con precio vigente y permiso para compartir. Se vuelve a verificar la foto al despachar. Las ofertas ambiguas o los cambios de producto no habilitan adjuntos.

Las cinco respuestas reales informadas por Astra se guardaron con su procedencia en `semantic-eval-luna-63d8533-windows-dirigido.json`. La prueba local reprocesa esos textos con el validador actual. La revisión final agrega cambios posteriores a la prueba Windows y requiere una generación nueva. No se ejecutó Luna en este entorno ni se aplicó la migración a un servicio remoto.

Para una validación posterior autorizada, comprobar primero la migración y el Bridge juntos en un entorno descartable. Las verificaciones de imagen usan PostgreSQL local y transporte sustituido. Los 100 escenarios integrales siguen pendientes.

La validación de huellas semánticas normaliza finales de línea de Windows y Linux. Se reforzó la detección de ofertas para evitar adjuntar fotos cuando el turno anterior contiene varias preguntas.

El recopilador de evidencia terminó sobre el árbol `0c98a8af2dcab6a416b37399e43cd3a511cb50a5`. Aprobó 42 suites con 318 pruebas, midió la cola sintética y dejó cinco rutas para validación específica. Ver `aceptacion-evidencia-atencion-v3-20261229.json`. La aceptación integral permanece pendiente.

La CI de `aa43e06` aprobó los seis trabajos de Windows y Linux. Ver [workflow 52581111234](https://github.com/Rivas2302/RivaStock/actions/runs/52581111234). La validación con Luna real y los servicios aislados sigue pendiente.

## 2026-12-29 · Correcciones de atención y validación

- Base remota `96d544e`, rama `feat/ia-unificada-luna`. Se conservaron los cambios existentes. Las correcciones del Bridge, la rúbrica y la configuración de pruebas se guardaron por separado. La copia de trabajo es `/workspace/scratch/32b574fe2d4f/RivaStock`.
- Se integró el parche de Astra para descripciones breves asociadas al ID, mínimos mayoristas respaldados por la enseñanza y disponibilidad negativa. Se añadió protección frente a estados de pedido sin verificar y se separó la rúbrica v3. El conjunto de casos permanece intacto.
- Las consultas de precio con nombre completo único, sin historial ni reglas, pueden resolverse desde el catálogo sin llamar al modelo. Variantes ambiguas, contexto, políticas y datos incompletos conservan el recorrido habitual. El resultado sigue pasando por el validador del catálogo.
- U0 y U8 continúan con evidencia parcial. U1 y U2 conservan las funciones de Skills y enseñanza previamente implementadas. U3 mantiene memoria y compactación; falta repetir su evaluación real. U4 conserva los controles de revisión de correcciones. U5 incorpora una medición local de la ruta de precio y mantiene pendiente medir al proveedor. U6 conserva permisos y confirmaciones de agentes. U7 conserva el procesamiento y las automatizaciones existentes. La aceptación integral de las nueve etapas sigue pendiente.
- Pasaron las regresiones dirigidas, los tipos del Bridge, la suite general con configuración local ficticia, lint, control de secretos y la prueba de trabajador con PostgreSQL WASM. La suite local del Bridge excluyó dos archivos MCP por las restricciones de sockets. La CI de Windows y Linux verifica la suite completa por separado.
- El informe original y sus respuestas se mantienen fuera del repositorio. La revisión automática rechazó publicar resultados del proveedor y sus métricas en un repositorio no verificado para esos datos. No se han generado respuestas nuevas con Luna en este entorno.
- La validación actual está en `docs/ai/VALIDACION_ASTRA_96d544e.md`.
- Próxima tarea concreta. Ejecutar `tools/rivastock-ai-bridge/windows/validate-luna.ps1 -IncludeMemory` en una copia aislada de esta rama con sesión autorizada y caché local de embeddings. Revisar las respuestas y adjuntos en un destino de prueba autorizado. La memoria persistente y los 100 recorridos requieren además un Supabase aislado y revisión funcional.
- Reversión. Revertir los commits propios en la rama de trabajo en orden inverso, conservando los cambios ajenos. No se desplegó ni activó ningún servicio.

## 2026-12-29 · Contexto SQL y precios exactos

Se revisó el hallazgo de Astra sobre el objeto de estado que devuelve la bandeja. El Bridge 2.4.30 admite el estado vacío o una tarjeta de catálogo idéntica al único producto seleccionado. El precio y la identidad se resuelven desde el catálogo. Historial, enseñanzas, fuentes, Skills, preferencias, memoria, contexto adicional o una tarjeta diferente conservan el recorrido de inferencia. La respuesta sigue pasando por el validador.

Se añadieron regresiones del trabajador y una prueba con funciones SQL de contexto y catálogo en PostgreSQL WASM. En esta última, la búsqueda de conocimiento, Skills, expiración y la búsqueda de stock son dependencias de prueba. El transporte y la inferencia también son sustituidos. La suite local del Bridge aprobó 469 pruebas y omitió una; se excluyeron además los dos archivos MCP en esta ejecución local. Lint, tipos, controles de secretos, presupuestos de rutas y las dos pruebas de trabajador con PostgreSQL WASM aprobaron.

La medición `benchmark-catalogo-contexto-20261229.json` usa 1.000 iteraciones por caso y un proveedor de prueba. La tarjeta idéntica y el estado vacío registraron cero llamadas al proveedor simulado. El contexto adicional y la generación forzada registraron una llamada por iteración. Los tiempos son locales y no miden la latencia ni los tokens de Luna.

U5 mantiene pendiente la medición con Luna real. U0–U8 conservan sus criterios de aceptación y la matriz de 100 escenarios sigue pendiente de validación integral con servicios aislados. No se instaló ni activó el Bridge y no se modificaron entornos compartidos.

La ejecución general local aprobó 1.609 pruebas Vitest y 24 pruebas Node. El recopilador de los 100 escenarios registró 44 suites aprobadas con 334 pruebas, una medición sintética de cola y cinco rutas reservadas a navegador o configuración. Ver `aceptacion-evidencia-contexto-precios-20261229.json`. El informe identifica el árbol evaluado y conserva la aceptación integral pendiente.

La primera CI de Windows detectó una diferencia de finales de línea al extraer SQL para la prueba nueva. Se normalizó CRLF en el lector de secciones. El recorrido local volvió a aprobar y se regeneró el informe de componentes sobre el árbol `abcd946a0f04ba7ca37107b86bfee0f24f593c83`. La CI posterior debe confirmar el ajuste en Windows.

La [CI 52626039321](https://github.com/Rivas2302/RivaStock/actions/runs/52626039321) aprobó los seis trabajos de aplicación, Bridge y navegador en Windows y Linux sobre `9aedcb7`. La revisión posterior solo actualiza la documentación y la evidencia local. La CI usa servicios interceptados y no acredita sesiones reales de Luna ni una instancia Supabase aislada.

## 2026-12-29 · Cierre de atención y preparación aislada

Se integró el ajuste del mínimo mayorista con cierre opcional y controles de cantidad, categoría y regla vigente. La rúbrica v4 reconoce foto e imagen únicamente en el seguimiento contextual y mantiene las afirmaciones prohibidas. El Bridge queda en 2.4.31.

Las regresiones dirigidas y los tipos aprobaron. La suite local del Bridge aprobó 471 pruebas, omitió una y excluyó los dos archivos MCP por las restricciones de sockets del entorno. Lint y control de secretos aprobaron. La prueba del SQL de automatizaciones usa PostgreSQL WASM con permisos y datos de prueba.

Se preparó el ejecutor descartable de Supabase con comprobaciones parciales de enseñanza, permisos, selección de Skills y automatizaciones, además de opciones para Luna y navegador. En este entorno faltan Docker, Supabase CLI y la sesión local de Luna. La ejecución integral quedó bloqueada antes de crear servicios. No se repitió la batería de memoria temporal ni se publicaron respuestas o métricas privadas. El procedimiento está en [VALIDACION_INTEGRAL_AISLADA.md](VALIDACION_INTEGRAL_AISLADA.md).

U0–U8 y los 100 escenarios conservan la aceptación integral pendiente. No se modificaron main, producción ni staging compartido y no se enviaron mensajes a clientes.

## 2026-12-29 · Aislamiento de Supabase y ejecución Windows

Se fijó Supabase CLI 2.114.0 como dependencia de desarrollo de npm. El ejecutor invoca su entrada JavaScript con Node y evita los intermediarios de shell de Windows. La copia descartable de la migración de ciclo de vida omite la creación de secretos y el cron que llama a la función externa. Las migraciones originales se conservan intactas. La auditoría de las 245 migraciones rechaza llamadas externas y cron desconocidos.

El ejecutor crea una red Docker interna propia y verifica sus contenedores y puertos antes de crear datos ficticios. Los clientes y el navegador bloquean destinos externos y redirecciones. No se configura ningún canal de envío. Se añadió una ejecución de SQL aislado en CI y un procedimiento Windows en `scripts/windows/validate-ai-integral.ps1`.

Las ocho pruebas locales de aislamiento, el typecheck y el control de secretos aprobaron. El preflight local no pudo iniciar Supabase por falta de Docker. Los 100 escenarios siguen pendientes de aceptación integral. La ejecución real de Windows, Luna y los recorridos funcionales restantes requiere el entorno descrito en [VALIDACION_INTEGRAL_AISLADA.md](VALIDACION_INTEGRAL_AISLADA.md).

La CI detectó incompatibilidades al inicializar el historial desde cero. Se ajustó el valor predeterminado de la copia de la migración 0006 y se preparó la aplicación del SQL con psql dentro del contenedor aislado, después de bloquear su salida. El SQL versionado se conserva intacto. La aceptación integral continúa pendiente.

## 2026-12-29 · Verificación aislada y cierre pendiente

- Se verificó la compatibilidad de la CLI npm de Supabase con Node en Windows y Linux. El procedimiento PowerShell está en `scripts/windows/validate-ai-integral.ps1`.
- La copia temporal de la migración de ciclo de vida elimina Vault y el cron con llamadas externas antes de iniciar Supabase. Las migraciones originales permanecen intactas. Se bloquea la salida de red de los contenedores antes de aplicar SQL y crear datos ficticios.
- La [CI 52654496071](https://github.com/Rivas2302/RivaStock/actions/runs/52654496071), sobre `4386214df25ed1add608deef17b788272dd31972`, aprobó los siete trabajos. Supabase y Chromium reales verificaron 70 recorridos parciales. La ejecución de Windows en CI cubrió aplicación, Bridge, navegador y comprobaciones del lanzador. Falta el procedimiento completo con Docker Desktop y Luna en Windows.
- La prueba de enseñanza encontró SQLSTATE 42702 al reclamar una simulación. Se corrigió con una migración aditiva y una regresión en PostgreSQL WASM. También se verificaron cambios de mínimo mayorista y revocación de delegación.
- Los 100 escenarios siguen pendientes de aceptación integral. Los 30 sin recorrido aislado registrado y las limitaciones de los 70 parciales están detallados en [la matriz](MATRIZ_ACEPTACION_IA_UNIFICADA_LUNA.md) y [el procedimiento](VALIDACION_INTEGRAL_AISLADA.md). La batería de Luna real no se ejecutó en este entorno por falta de sesión autorizada y Docker local.
- No se modificaron main, producción ni staging compartido. No se enviaron mensajes a clientes.

## 2026-12-29 · Presupuesto y avisos de catálogo

Se verificó el límite inclusivo del presupuesto en el contexto SQL del trabajador. Se corrigió un aviso de búsqueda que podía incluir productos anteriores al filtro. La migración es aditiva y quedó solo en la rama de trabajo.

La [CI 52656758182](https://github.com/Rivas2302/RivaStock/actions/runs/52656758182) aprobó el trabajo de Supabase aislado sobre `24e24251a5faf8e9a1f12b11b0edd21cb52dff74` con 71 recorridos parciales. La matriz y el procedimiento de cierre detallan las 29 rutas sin evidencia aislada y la validación integral pendiente. No se ejecutó Luna real ni se modificaron entornos compartidos.

## 2026-12-29 · Borradores y validación de plataformas

La [CI 52658038421](https://github.com/Rivas2302/RivaStock/actions/runs/52658038421) aprobó sus siete trabajos sobre `5b68bc7b9d74ef71e901c383b3d0fea377a34aed`. Incluye aplicación, Bridge y navegador en Windows y Linux, además de Supabase aislado en Linux.

Se verificó la reapertura y edición de un borrador comercial, el rechazo entre negocios y la revalidación del precio cambiado mediante RPC reales de Supabase. La URL de imagen es un dato ficticio y no se descarga ni publica. La prueba financiera omitió por error la cadena previa de funciones de IA; se ajustó su fixture para excluir el envoltorio de catálogo que ya se prueba en Supabase aislado. La suite general local y la CI de ambas plataformas aprobaron.

Hay 72 recorridos aislados parciales y 28 sin recorrido aislado registrado. Los 100 siguen pendientes de aceptación integral. Falta Luna real y el procedimiento completo en Windows con Docker Desktop, además de los recorridos de canal y programador aislados. No se modificaron entornos compartidos ni se enviaron mensajes a clientes.

## 2026-12-29 · Precios ocultos y enseñanzas extensas

La [CI 52662817314](https://github.com/Rivas2302/RivaStock/actions/runs/52662817314) aprobó 7/7 trabajos sobre `d3e6d8d6ebbf92b4d9d26b8e19b04642c206807d`. Supabase aislado y Chromium verificaron 74 recorridos parciales. La reapertura de borradores, el precio oculto en el contexto y 45 enseñanzas aprobadas presentes en el prompt tienen comprobaciones aisladas.

La prueba de configuración de catálogo reveló permisos faltantes en la instalación limpia. Se agregó un permiso de tabla para usuarios autenticados bajo las políticas RLS existentes. La migración quedó en la rama de trabajo.

Quedan 26 escenarios sin recorrido aislado registrado. Los 100 conservan la aceptación integral pendiente, incluida la validación con Luna real y el procedimiento completo en Windows con Docker Desktop. No se modificaron entornos compartidos ni se enviaron mensajes.

## Cierre desde 66c0d71

Se prepararon recorridos adicionales para los 26 escenarios sin evidencia aislada y un lanzador Windows que crea una copia independiente. Los recorridos incluyen catálogo y fotos, límites de contexto, permisos, concurrencia, almacenamiento privado y extracción en navegador. El transporte de canales y las transcripciones de medios siguen sin utilizar servicios reales. La evidencia solo se contará después de aprobar la CI correspondiente. La aceptación integral y la sesión real de Luna requieren revisión independiente.

## Cierre validado en CI desde 66c0d71

La [CI 52669494395](https://github.com/Rivas2302/RivaStock/actions/runs/52669494395) aprobó 7/7 trabajos sobre `d1ccec850fb6222f44d750d2200ca4decb08d12b`. Se verificaron 100/100 recorridos aislados parciales, incluidos los 26 antes pendientes. Se corrigió la preparación de OCR, la identidad del trabajador de prueba y la denegación de micrófono en Chromium.

La suite general local, lint, control de secretos y 14 controles de aislamiento aprobaron. La CI ejecutó aplicación, Bridge y navegador en Windows y Linux. Supabase aislado y el navegador de integración se ejecutaron en Linux. El lanzador Windows tiene comprobación de sintaxis en CI, pendiente de ejecución completa en Windows con Docker Desktop y sesión autorizada.

Los 100 escenarios conservan el estado integral pendiente. Faltan la ejecución y revisión de Luna real, la verificación completa del lanzador Windows y las validaciones de servicios externos y programador real indicadas en la matriz. No se habilitó ningún canal de clientes ni se modificaron main, producción o staging compartido.

La [CI 52670538523](https://github.com/Rivas2302/RivaStock/actions/runs/52670538523) aprobó 7/7 trabajos sobre `319ad22f81d941128a59fd70f2ec8bfb53db50b9`. Los 100 recorridos parciales incluyen ahora el despachador con transporte local inyectado para timeout y HTTP 429.

El preflight local de Luna terminó bloqueado con `bridge_home_missing`, cero casos de modelo y código 2. El preflight de Supabase local informó Docker ausente. Se agregó un recorrido independiente de activación, ejecución y pausa por `pg_cron` en la base descartable cuando la extensión está disponible. Su resultado se informa por separado.

La [CI 52671606232](https://github.com/Rivas2302/RivaStock/actions/runs/52671606232), sobre `d97a023bf40897a01e722f445468d37f54604cba`, aprobó 7/7 trabajos, 100 recorridos parciales y el recorrido adicional de `pg_cron` con activación, ejecución y pausa reales en Supabase descartable. La aceptación integral continúa pendiente por la falta de Luna autorizada y de ejecución completa del procedimiento Windows.

## 2026-12-30 · Aislamiento de puertos con Docker Desktop

- Base remota incorporada `122d19f482bff1aa1f85a1f0414a8c1ff76e6ffc`, rama `feat/ia-unificada-luna`, descendiente de `bb6ef5f15ae12f05c9d2e9803a27c2fbc023aaba`. Se conservó su corrección para Git nativo en Windows PowerShell 5.1. Los cambios de este bloque se limitan al lanzador de validación, sus pruebas, CI y documentación. No modifican `main`, producción, staging compartido ni canales de clientes.
- Kevin informó que Windows aprobó 23/23 respuestas reales de Luna y 41/41 casos de memoria offline, con cero fallos críticos y cero respuestas vacías. Se registra como evidencia aportada por el usuario. No se repitieron esas baterías.
- Causa investigada. Docker Desktop puede ignorar la restricción de publicación de la red personalizada usada por Supabase. El valor de red aislado puede decir loopback mientras el mapeo real queda en direcciones wildcard. La alternativa documentada para Docker y probada como alternativa para Supabase usa `default-network-opts` para redes bridge nuevas.
- `scripts/windows/validate-ai-integral.ps1` importa `ai-docker-loopback.psm1`. El módulo prueba el valor efectivo creando y eliminando una red vacía sin publicar puertos. Si no está restringido, preserva los bytes del `daemon.json`, añade solo el valor loopback para redes bridge nuevas y reinicia Docker Desktop cuando no hay contenedores activos ni políticas de reinicio que pudieran reactivarlos.
- La configuración original se restaura tras la ejecución. El journal de recuperación se guarda solo durante el cambio temporal. Si se interrumpe el proceso, la siguiente ejecución intenta recuperar el archivo y comprueba su huella antes de restaurarlo. El validador Node mantiene su rechazo estricto de cualquier `HostIp` distinto de `127.0.0.1` o `::1`.
- Se añadieron regresiones de PowerShell para combinar el `daemon.json` sin perder otras opciones y rechazar configuraciones inválidas. Las pruebas Node comprueban los mapeos IPv4 e IPv6, incluido wildcard y dirección vacía.
- El módulo usa acceso explícito a propiedades JSON opcionales para admitir la configuración vacía habitual bajo `Set-StrictMode`. La CI Windows `52743235149` encontró que PowerShell 5.1 enumeraba un arreglo JSON vacío y lo convertía en `$null`, dejando pasar `bridge: []`. Se corrigió el lector para preservar arreglos vacíos y la regresión ahora informa el caso exacto.
- En esta máquina Linux, `npm test` aprobó 294 archivos y 1.609 pruebas Vitest, más 24 pruebas Node. `npm run test:ai-isolated-guards` aprobó 15/15. `npm run test:ai-worker-postgres` aprobó 3/3. Lint, control de secretos y `git diff --check` aprobaron.
- El preflight de `npm run test:ai-isolated -- --check` auditó 251 migraciones y quedó bloqueado por `missing_tools: docker`. No inició Supabase ni evaluó Luna. PowerShell y Docker Desktop no están disponibles en esta máquina, así que la prueba de módulo se reserva a CI Windows y la confirmación final del enlace a la PC de Kevin.
- La [CI 52744616928](https://github.com/Rivas2302/RivaStock/actions/runs/52744616928) aprobó 7/7 trabajos. Windows PowerShell 5.1 pasó la regresión de JSON vacío. El primer intento del E2E Windows tuvo un fallo aislado al renderizar una región móvil. El reintento solo de ese trabajo aprobó, así que el fallo no se reprodujo. Supabase aislado registró 100 recorridos parciales y el programador descartable aprobado.
- U0–U8 continúan sin certificación integral. La CI informa `integral_acceptance: false`. Docker Desktop real de Kevin y la ejecución completa del lanzador en su PC siguen pendientes. No se repitieron las 23 respuestas reales de Luna ni las 41 pruebas offline de memoria informadas por Kevin.
- La [CI 52746792778](https://github.com/Rivas2302/RivaStock/actions/runs/52746792778) aprobó 7/7 trabajos sobre `5f6a74a45f942a61a5c112a1966b95739067c044`, incluido el análisis PowerShell del lanzador `-SkipLuna` y las pruebas de regresión del módulo. La CI no usó Luna. La prueba integral de Windows todavía debe confirmar los `HostIp` efectivos y la restauración de la configuración del daemon.

### 2026-12-30 · Inicio de Docker Desktop y ProgramData

La captura de Windows informó que Docker Desktop no pudo resolver la carpeta conocida `ProgramData`. El lanzador filtraba `ProgramData` y `ALLUSERSPROFILE` al iniciar el validador. Se preservan estas variables del sistema y se recuperan desde la carpeta conocida de Windows si faltan. El validador se detiene antes de modificar Docker cuando la carpeta no se puede resolver o no existe. El cambio afecta solo al entorno de los procesos de validación.

Se agregó una regresión de PowerShell que simula el entorno filtrado y comprueba el rechazo de una ruta inexistente. La causa del cierre de Docker en la PC aún requiere confirmación. No se modificaron la instalación de Windows ni los datos de Docker.

La CI `52774657981` reveló que PowerShell 5.1 también puede devolver vacía la carpeta conocida de .NET si faltan las variables. Se incorporó una consulta de solo lectura a la ubicación registrada de Windows como alternativa y se mantuvo la comprobación de existencia. La [CI 52775921151](https://github.com/Rivas2302/RivaStock/actions/runs/52775921151) aprobó 7/7 trabajos en `eb86a16e33e0dcfc7983a5e7160ba16a3a7e8879`, incluida la regresión en PowerShell 5.1. El inicio real de Docker Desktop en la PC sigue pendiente.

## 2026-12-30 · Corrección de publicación local

Se reemplazó la modificación global de Docker por un proxy local que fija `HostIp=127.0.0.1` antes de crear contenedores. Se agregó una comprobación efectiva con un contenedor descartable y verificación de cada inicio. Se conservan los controles de red, migraciones, credenciales y salida. El lanzador reutiliza copias independientes limpias y dependencias vigentes. No reinicia Docker ni repite las evaluaciones aprobadas de Luna y memoria. La validación completa en Docker Desktop Windows sigue pendiente.

La [CI 52796181582](https://github.com/Rivas2302/RivaStock/actions/runs/52796181582) aprobó 7/7 trabajos del código `1554570b4c0779ad0ca31f951bbd7bf9dc851d03`. Supabase Linux completó 100 recorridos parciales, navegador y programador. La aceptación integral sigue pendiente de la ejecución del lanzador actualizado con Docker Desktop en Windows. No se modificó la configuración global de Docker ni se repitieron las evaluaciones dirigidas aprobadas de Luna y memoria.

## 2026-12-30 · Consolidación de cierre U0–U8

Kevin informó la ejecución Windows de `0df9dce` con 100/100 escenarios aislados, 251 migraciones verificadas, navegador y programador aprobados, limpieza correcta y Docker intacto. Se conservan los 23/23 resultados reales de Luna y 41/41 de memoria offline comunicados anteriormente. El informe local indicado no estuvo disponible para lectura directa. No se repitieron pruebas aprobadas.

Se revisaron la matriz y los requisitos del plan. La [guía de cierre](CIERRE_PRODUCCION_IA_UNIFICADA_LUNA.md) distingue la integración aún por acreditar, las métricas y los controles de actualización y recuperación que requieren contrastar evidencia. Incluye el orden de publicación y reversión, sujeto a autorización. No hubo fusión, despliegue, cambios en entornos compartidos ni mensajes a clientes.

## 2026-12-30 · Cierre dirigido y evidencia de Astra

Astra confirmó 24/24 casos semánticos, con 23 respuestas reales de Luna xhigh, un control determinista y 23 muestras de latencia y tokens. No informó fallos críticos, respuestas vacías ni errores del proveedor. Confirmó también el árbol de `0df9dce` para los 100 recorridos aislados aprobados. Se conserva la evidencia de 41 pruebas de memoria offline.

Se preparó `--run --closure` para comprobar recuperación de un trabajador con Luna y reversión de enseñanza en la base descartable, sin repetir las baterías aprobadas. También se agregó un resumen local de métricas de informes existentes. El preflight local auditó 251 migraciones y quedó bloqueado por Docker ausente. No se ejecutó Luna ni se inició Supabase. Las pruebas dirigidas del lanzador y el resumen pasaron, con un control de socket omitido por el entorno.

La [guía de cierre](CIERRE_PRODUCCION_IA_UNIFICADA_LUNA.md) identifica la integración, métricas y ensayo operativo pendientes. No se modificó código de producto, main, producción ni staging compartido. No se enviaron mensajes a clientes.
