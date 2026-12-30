# Cierre de IA unificada para producción

## Certificación Windows y respaldo · 30/12/2026

[Windows 52826191966](https://github.com/Rivas2302/RivaStock/actions/runs/52826191966) aprobó en `8d5bc88` la instalación de 2.4.2, reversión tras inicio fallido de 2.4.31, actualización firmada, reinicio, desinstalación con estado conservado y limpieza. Se usó el empaquetador real con clave efímera de prueba y transporte local simulado. La corrección se limita al cierre del IPC tras un fallo de inicio. La regresión y el chequeo de tipos aprobaron localmente.

La actualización incremental de Supabase de `77a21ba` fue aprobada según el informe de Astra comunicado por el usuario. No se repitieron las baterías. Queda verificar el artefacto definitivo con la clave pública de distribución y completar el respaldo y su restauración aislada antes de una publicación autorizada. Ver [procedimiento de respaldo y despliegue](PROCEDIMIENTO_RESPALDO_DESPLIEGUE_LUNA.md).

## Actualización aislada de Supabase · 30/12/2026

El usuario informó que Astra verificó el informe privado `6b014ef6-0ccf-484f-ab5a-61459e7eb106.json`, correspondiente a `77a21ba`, con actualización incremental desde la versión anterior aprobada en Supabase aislado. El JSON no estuvo disponible para inspección directa en esta sesión. Se conserva la evidencia dirigida anterior sin repetirla.

El ensayo de Windows del paquete firmado se ejecuta por separado en un runner Windows descartable de GitHub. Usa el empaquetador y las versiones reales del Bridge, con una clave Ed25519 de prueba efímera y un transporte local simulado. Su resultado debe comprobarse en la ejecución de GitHub Actions. La certificación del artefacto definitivo exige además cotejar su firma con la clave pública de confianza y verificar la huella del paquete autorizado. Una firma de prueba no acredita la clave de distribución. Ver [procedimiento de respaldo y despliegue](PROCEDIMIENTO_RESPALDO_DESPLIEGUE_LUNA.md).

## Controles operativos de la candidata · 30/12/2026

Astra verificó el informe privado `8e19be06-9e32-4136-b6e0-56e99dcfc8b7.json` para `f5a2d5d`. El usuario comunicó aprobación de Luna real en `xhigh`, recuperación de tarea, reversión de enseñanza, aislamiento y limpieza. El turno informado tardó 9.770 ms. El JSON original no estuvo disponible en esta sesión. Es una muestra de latencia, sin estimación de p95. Se conserva la evidencia anterior de 23/23 respuestas reales, un control determinista, 41/41 pruebas de memoria offline y 100/100 recorridos aislados. No se repitieron esas baterías.

| Control | Evidencia y alcance |
| --- | --- |
| Actualización y reversión del supervisor | Cuatro pruebas locales ejecutaron el supervisor, la verificación Ed25519, la preparación del paquete y procesos reales. Usaron paquetes y trabajadores sintéticos, sin acceso a servicios externos. Cubren actualización sana con drenaje, fallo tras activación con vuelta a la versión anterior, desconexión y activación interrumpida. No acreditan instalación de Windows ni un paquete de distribución firmado. |
| Historial de migraciones | La comparación del árbol Git contra `9642728167cfaec08c5e5de7cf86a21d39dd6b6f` encontró 219 definiciones intactas y 32 nuevas en orden. Huella del manifiesto candidato `be0a97a83a74202f2361d5c133866e9d32000f18b12cddf0c9b1be3622b61ef9`. La referencia es código de main, no una comprobación de la versión desplegada. |
| Datos y permisos | La prueba del verificador SQL en PostgreSQL local con esquema sintético detectó pérdida de datos y cruces entre negocios. Se preparó un ensayo incremental en Supabase descartable desde la base fijada, con datos de dos negocios y lectura posterior bajo el rol anterior. Docker no está disponible aquí, por lo que el ensayo completo queda pendiente. |
| Compatibilidad de trabajadores | La regresión SQL local comprobó que un trabajador sin protocolo de revisión no reclama el cambio de Skill preparado. No demuestra instalación del Bridge anterior en Windows. |

### Ensayo dirigido de versiones

Desde un clon completo y limpio de la rama de trabajo, con Node, dependencias instaladas y Docker disponible, ejecutar en Windows o Linux

```powershell
node scripts/ai-version-migration-plan.mjs
node --import tsx --test scripts/test-ai-version-closure.mjs scripts/test-ai-version-migration-plan.mjs scripts/test-ai-version-probe-pg.mjs scripts/test-ai-change-preflight.mjs
node --import tsx scripts/validate-ai-isolated.mjs --run --version-closure
$LASTEXITCODE
```

El último comando usa exclusivamente la instancia descartable y las copias neutralizadas de migraciones del lanzador existente. No solicita Luna ni ejecuta los 100 recorridos. Requiere la historia Git de la referencia fijada. Revisar `version_closure`, `environment` y limpieza en el informe privado bajo `~/.rivastock-ai-bridge/validation/integral`. Código 0 acredita el ensayo dirigido de base y limpieza, 2 indica entorno bloqueado y 1 indica fallo. La ejecución aquí devolvió 2 por falta de Docker. Los ensayos locales no sustituyen una restauración de respaldo, una instalación firmada de Windows ni una reversión de publicación.

### Preparación de publicación y recuperación

La candidata queda preparada para revisión y ensayo, con autorización de publicación pendiente. Antes de promover, confirmar la versión realmente desplegada y comparar su esquema y artefactos con la referencia fijada. Si difieren, recalcular el ensayo desde esa versión. Verificar el ensayo incremental aislado y una instalación nueva con el paquete de distribución firmado en Windows, su reinicio y desinstalación cuando exista ese artefacto. Conservar el instalador anterior compatible y su firma.

Antes de cualquier migración autorizada, confirmar el destino y ejecutar `npm run backup:db -- --with-storage` según AGENTS.md. Exigir `verification: "passed"` de base y Storage, conservar el respaldo fuera del repositorio y verificar su restauración en una instancia aislada. Ensayar lectura y permisos de la versión compatible sobre el esquema nuevo, y verificar las capacidades del trabajador. Conservar registros y huellas de los artefactos.

Ante una actualización fallida durante la activación, el supervisor conserva la versión anterior y recupera la activación pendiente. Después de confirmar una versión, la recuperación de publicación exige un artefacto firmado compatible y un procedimiento de reversión autorizado. Pausar los flujos afectados, detener trabajos nuevos, reconciliar tareas y entregas ambiguas y mantener atención humana. Conservar las migraciones aditivas, los datos y la auditoría. No restaurar sobre ventas posteriores. Reactivar solo después de verificar permisos, versiones y salud. No se realizaron acciones en producción, main ni staging compartido.


## Consolidación y ejecución dirigida · 30/12/2026

Astra verificó los informes locales y comunicó 24/24 casos semánticos aprobados. Son 23/23 respuestas reales de GPT-6 Luna en `xhigh` y 1/1 control determinista. Se informaron cero fallos críticos, respuestas vacías o errores del proveedor y 23 muestras de latencia y tokens. Astra también confirmó que el informe Windows corresponde al árbol de `0df9dce` y aprueba los 100 recorridos aislados. Esta sesión recibió los resultados comunicados, sin los JSON originales ni sus valores individuales.

La ejecución dirigida usa `--run --closure`. Reutiliza las evidencias anteriores y omite la batería semántica, memoria offline, los 100 recorridos, navegador y programador. Dentro de la instancia descartable comprueba una recuperación de arrendamiento del trabajador con una respuesta real de Luna, y la restauración de una enseñanza con control entre negocios. La simulación de revisión de enseñanza es una fixture SQL y queda identificada como tal. El transporte de bandeja está limitado a RPC locales sin envío a canales. La inferencia se solicita una sola vez para ese recorrido, en Luna `xhigh`.

La ejecución local del lanzador quedó bloqueada antes de iniciar servicios por `missing_tools: docker`. Se auditaron 251 migraciones sin aplicarlas en esta máquina. No hubo llamadas a Luna ni se repitieron baterías. Las seis pruebas nuevas del resumen y los controles de bloqueo aprobaron. La regresión del ejecutor aislado tuvo 21 aprobadas y una omitida por la restricción de sockets del entorno. La ejecución dirigida real sigue pendiente.

### Ejecución dirigida en Windows

Usar una copia independiente y limpia de `feat/ia-unificada-luna` con las dependencias del proyecto y Bridge instaladas, Docker Desktop disponible y la sesión autorizada del Bridge. No modificar la configuración global de Docker. Desde la raíz de esa copia

```powershell
node --import tsx scripts/validate-ai-isolated.mjs --run --closure
$LASTEXITCODE
```

El lanzador conserva la comprobación de red y puertos locales, la neutralización de migraciones externas en la copia aislada, el bloqueo de destinos externos y la limpieza. Guarda un informe privado bajo `~/.rivastock-ai-bridge/validation/integral`. El código 0 acredita solo los controles dirigidos, el 2 indica bloqueo y el 1 indica fallo. Un fallo de limpieza invalida la ejecución. Revisar `directed_closure`, `worker_luna`, las etapas y los tokens disponibles antes de evaluar el cierre. La prueba no acredita la publicación ni la reversión de una versión desplegada.

Para resumir las 23 muestras existentes sin inferencia adicional, usar el archivo `semantic-24.json` original. El segundo argumento opcional es un informe de base con los mismos casos y configuración. Sustituir las rutas por las de los informes privados existentes.

```powershell
node scripts/ai-closure-metrics.mjs "C:\ruta-privada\semantic-24.json"
```

La salida excluye respuestas y preguntas. Informa cantidad de muestras, p50 y p95 de turno y proveedor, y tokens disponibles. Una comparación exige revisar además equipo, carga y condiciones. Los informes semánticos no contienen cola, despacho ni correcciones por cada 100 respuestas. Para cerrar U5 se necesitan trazas integradas comparables con carga y una base equivalente. Un solo recorrido dirigido no establece un p95 estable.

### Criterios todavía abiertos

La calidad semántica supera el objetivo comunicado del 95 % en esta muestra. Revisar la rúbrica y la naturalidad en los originales y comprobar si ya existen las repeticiones críticas previstas. No repetir los 24 casos por defecto. Para la integración U8 aún se necesita contrastar la muestra de interfaz y servidor, roles, memoria persistente, permisos y acciones con el Bridge real en el entorno aislado. El recorrido dirigido cubre una parte de esa composición y la recuperación de un arrendamiento.

La reversión de una enseñanza y la recuperación de una tarea son controles diferentes de una reversión de versión. Para la entrega, ensayar en copias aisladas la instalación nueva y la actualización desde la versión anterior con y sin datos. Conservar un respaldo verificado, comprobar la lectura de datos tras volver a una versión compatible, el rechazo de workers incompatibles y el mantenimiento de permisos y auditoría. Registrar versiones, resultado y procedimiento de recuperación. El ensayo operativo de publicación y reversión sigue pendiente.

Quedan por contrastar las mediciones de experiencia humana, los tamaños y accesibilidad previstos en el plan, y las trazas de rendimiento por etapa y carga. Reutilizar CI y evidencias Windows para cada punto ya cubierto. La autorización de fusión, publicación y activación permanece pendiente.

## Registro previo a la confirmación de Astra

Candidata evaluada `0df9dce7466b3cb19b502c766dd35ffe0b0548d6`, rama `feat/ia-unificada-luna`. La documentación de cierre posterior no modifica código ejecutable. No hay autorización de fusión, publicación, migración ni activación. Estado de publicación y activación pendiente.

## Evidencia consolidada

| Control | Resultado | Alcance y procedencia |
| --- | --- | --- |
| Supabase aislado Windows | 100/100 escenarios, 251 migraciones verificadas | Resultado comunicado por Kevin para `0df9dce`. Los recorridos aislados son parciales respecto de la aceptación integral. |
| Navegador y programador | Aprobados | Resultado comunicado para la misma ejecución Windows. El programador aislado ya tenía evidencia de activación, ejecución y pausa con pg_cron en CI. |
| Limpieza y Docker | Sin fallos de limpieza y configuración original intacta | Resultado comunicado para Windows. No se modificó Docker en esta revisión documental. |
| Luna real | 23/23 respuestas aprobadas | Resultado comunicado previamente por Kevin desde Windows, con cero fallos críticos y cero respuestas vacías. |
| Memoria offline | 41/41 aprobadas | Resultado comunicado previamente por Kevin desde Windows. No equivale a una prueba de persistencia integrada entre sesiones con el proveedor real. |
| CI | 7/7 trabajos aprobados | [CI 52796181582](https://github.com/Rivas2302/RivaStock/actions/runs/52796181582) sobre el código `1554570`. La comparación con `0df9dce` muestra solo cambios documentales. La CI no usó Luna real. |

El informe local comunicado se identifica como `65b48694-9ecb-42d6-8acb-fa3919cd646e.json`. Su contenido no estuvo disponible en esta sesión. Los resultados Windows se registran como informados por el usuario, sin verificar directamente el JSON, sus detalles ni su huella. Conservar el original privado y, si se requiere auditoría, incorporar una versión desidentificada o una referencia verificable a la revisión, comandos y resultados. No publicar datos de clientes, credenciales ni respuestas privadas.

### Requisitos identificados en el registro previo

Los puntos siguientes corresponden al plan U0–U8, secciones 4 a 6. Se aprovecha toda evidencia válida. Una comprobación nueva se limita a la dimensión que falte después de revisar el informe original.

| Requisito | Evidencia que falta confirmar | Cierre mínimo |
| --- | --- | --- |
| U8, integración de U1–U7 | No se acreditó un recorrido conjunto de interfaz, servidor, Supabase aislado y Bridge compatible con Luna Muy alto, dos negocios y roles diferentes. Los 100 recorridos aislados y las 23 respuestas reales no prueban por sí solos esa composición. | Comprobar una muestra representativa en el entorno aislado, con transporte de canal sin salida. Cubrir enseñanza/aprobación y permisos, referencias y memoria tras reinicio/olvido, catálogo/acciones confirmadas, delegación y recuperación. Reutilizar los recorridos ya aprobados para las aserciones deterministas. Nunca enviar a clientes. |
| U2, U3, U8, calidad conversacional | El 23/23 informado equivale a 100 % en esa muestra. Falta revisar su rúbrica, cobertura, repeticiones de casos críticos y resultados individuales contra el conjunto planificado de 24 casos. No hay evidencia suficiente para afirmar que el caso restante falló. | Revisar primero el informe original y distinguir respuestas del modelo de controles deterministas. Completar únicamente casos críticos o datos de rúbrica faltantes bajo cuota autorizada. El objetivo del plan es al menos 95 % de decisiones correctas y cero fallos críticos. |
| U5, rendimiento y capacidad | Falta confirmar una comparación comparable antes/después de latencia por etapa y volumen, repeticiones y correcciones por 100 respuestas, con tamaño de muestra, configuración, equipo y tokens disponibles. La latencia del proveedor por sí sola no mide la demora de extremo a extremo. | Recuperar métricas existentes si están en el informe o trazas desidentificadas. Medir solo los huecos con la misma batería y carga. Separar cola, modelo, herramientas y despacho simulado. No presentar un p95 estable con una muestra pequeña. |
| U2, U8, experiencia | Falta evidencia de los tiempos de una persona para enseñar una regla sencilla y completar la configuración inicial, y de la cobertura exacta de accesibilidad y tamaños solicitados. El navegador aprobado acredita sus recorridos ejecutados. | Revisar la cobertura de los recorridos existentes para 320, 360, 390, 768 y 1440 px, temas, teclado/táctil, dictado denegado, navegación, borradores y reconexión. Medir solo lo no cubierto. Metas de piloto inferiores a 1 y 5 minutos respectivamente, separando tiempo humano y del sistema. |
| U0, U8, actualización y recuperación | Las 251 migraciones verificadas no demuestran por sí solas actualización desde la versión anterior con y sin datos, ni instalación Windows firmada, actualización, reinicio, recuperación, conservación y desinstalación del Bridge. | Contrastar resultados existentes de CI y Windows con esos controles. Completar en copia aislada únicamente los que no estén acreditados, incluida negociación de capacidades y rechazo de workers incompatibles. |
| U8, seguridad y aceptación | La matriz mantiene pendiente la aceptación integral. No se dispone aquí del detalle por escenario para confirmar que cada aserción obligatoria de la sección 5 y los controles de la sección 6 corresponden a la misma candidata. | Vincular cada escenario a sus evidencias y separar dobles, pruebas de componentes y recorridos integrados. Confirmar cero cruces, salidas reales, escrituras no autorizadas, duplicados, precios sin respaldo y confirmaciones falsas. Verificar controles de calidad, instalación y regresión vigentes sin repetir los ya aprobados. |

El adaptador de canal debe permanecer sin salida durante las pruebas. La validación de un canal externo con credenciales reales no es requisito para completar la batería aislada del plan. Cualquier piloto con envíos externos requiere autorización específica.

## Preparación de publicación y reversión

1. Fijar el SHA candidato y cotejar cambios concurrentes. Cerrar los requisitos pendientes y conservar resultados desidentificados de la misma revisión. Mantener funciones y envíos desactivados por defecto.
2. Preparar inventario de migraciones, funciones, web y Bridge. Revisar compatibilidad entre versiones y reconciliar historiales mediante definiciones reales. No ejecutar sincronizaciones masivas ni reparar historiales a ciegas.
3. Antes de cualquier migración autorizada, confirmar el destino y generar respaldo con `npm run backup:db -- --with-storage`. Exigir `verification: "passed"` para base y Storage, guardar fuera del repositorio con acceso restringido y ensayar recuperación en un entorno aislado. Estas acciones productivas no se ejecutaron en esta revisión.
4. Con autorización expresa, seguir la política del repositorio para publicar desde main ya publicado en GitHub. Aplicar solo cambios compatibles y revisados, comprobar versiones y firma del Bridge y mantener el flujo nuevo apagado. La fusión y cualquier despliegue requieren autorización.
5. Solicitar autorización separada para un negocio piloto bajo revisión humana y sin activar envíos automáticos. Verificar reglas, fuentes, permisos, cola y latencia antes de ampliar. Registrar por separado publicado y activado.
6. Ante filtraciones, acciones indebidas, precios sin respaldo, duplicados o fallos críticos, detener la expansión, pausar el flujo, invalidar trabajos antiguos y conciliar entregas ambiguas sin reenvío automático. Volver a una versión compatible que preserve permisos y auditoría o mantener atención humana. No eliminar datos ni restaurar sobre ventas nuevas como primera medida.

Referencias [Plan](PLAN_EJECUCION_IA_UNIFICADA_LUNA.md), [matriz](MATRIZ_ACEPTACION_IA_UNIFICADA_LUNA.md), [validación](VALIDACION_IA_UNIFICADA_LUNA.md) y [procedimiento aislado](VALIDACION_INTEGRAL_AISLADA.md).
