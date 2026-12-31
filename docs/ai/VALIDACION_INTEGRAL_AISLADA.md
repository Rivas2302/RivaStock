# Validación integral aislada de IA

El ejecutor prepara una instancia local descartable de Supabase con un identificador único, puertos libres y copias verificadas de las migraciones. Crea dos negocios ficticios y verifica un marcador aleatorio antes de acceder a los datos. Los clientes rechazan destinos externos y redirecciones. El navegador restringe HTTP y WebSocket a la aplicación y al Supabase locales. No se configura ningún canal de envío.

La copia temporal de la migración de ciclo de vida omite la creación de secretos de Vault y la programación de la purga externa. La migración versionada se conserva intacta. Para una instalación desde cero, la copia de `0006_fk_quote_client.sql` elimina el valor predeterminado de texto antes de convertir la columna a UUID. El ejecutor rechaza llamadas de red y cron desconocidas en las demás migraciones. Supabase se inicia en una red Docker propia con publicación de puertos en loopback. Antes de crear datos de prueba, un contenedor auxiliar aplica reglas de salida en el espacio de red de cada contenedor de Supabase. Solo admite loopback, respuestas a conexiones entrantes y las direcciones de los contenedores de la red propia. Se bloquea el resto del tráfico IPv4 e IPv6. Si falla el aislamiento o detecta otra red o puertos expuestos fuera de loopback, la ejecución se detiene. El auxiliar requiere construir una imagen local de Alpine con iptables y permiso NET_ADMIN limitado al espacio de red del contenedor. Se elimina la imagen etiquetada y la red al finalizar.

Después de restringir la red, el ejecutor aplica las copias SQL en orden mediante `psql` dentro del contenedor PostgreSQL verificado. Esto comprueba el SQL y los flujos locales. El mecanismo de migración remota de Supabase requiere una validación separada.

Los datos de prueba se crean con permisos explícitos de fixture en la instancia descartable. Las comprobaciones de acceso de usuarios usan sus sesiones autenticadas y conservan las políticas de las migraciones. El permiso del servicio para escribir fixtures no acredita los permisos de producción.

La migración aditiva `20261229000200_products_authenticated_access.sql` concede al rol autenticado las operaciones sobre productos que requieren los recorridos de stock. Las políticas de filas y los disparadores siguen activos. La migración quedó en la rama de trabajo y requiere revisión antes de cualquier despliegue. La migración aditiva posterior concede lectura de las tres columnas de colaboradores que consulta la política de productos. La RLS de colaboradores continúa activa.

## Preparación en Windows

Usar una copia limpia de `feat/ia-unificada-luna` con Node 24, npm, Docker Desktop en modo Linux y Git. Docker debe usar un contexto local. El script verifica la rama remota e instala las dependencias y Chromium. La CLI de Supabase queda fijada en npm y puede descargar imágenes durante la preparación. Para Luna se requiere una sesión autorizada del Codex Bridge con `auth.json` local. Si se usa otra ubicación, establecer `AI_BRIDGE_CODEX_HOME`.

```powershell
.\scripts\windows\validate-ai-integral.ps1
```

El script copia temporalmente solo el archivo de autenticación a un directorio privado sin la configuración de herramientas del usuario y lo elimina al finalizar. La sesión del proveedor puede renovar sus credenciales durante la prueba. Si la autenticación se almacena únicamente en el gestor de credenciales, este procedimiento se bloquea y requiere una sesión local compatible. No copiar credenciales al repositorio. Las opciones `-CheckOnly`, `-SkipInstall`, `-SkipLuna` y `-SkipBrowser` permiten reducir la ejecución.

También se puede ejecutar manualmente:

```powershell
git switch feat/ia-unificada-luna
git pull --ff-only
npm ci --no-audit --no-fund
npm --prefix tools/rivastock-ai-bridge ci
npx playwright install chromium
docker context inspect
node node_modules/supabase/dist/supabase.js --version
npm run test:ai-isolated -- --check
npm run test:ai-isolated -- --run --luna --browser
```

El último comando solicita la batería de atención con el proveedor real y un turno adicional del trabajador contra el Supabase local. Es la única comunicación externa prevista durante la validación y puede consumir cuota de Luna. El ejecutor de atención hace una consulta previa y, si responde, las 23 consultas de proveedor y un control automático. La batería de memoria temporal ya validada no se repite. Si solo se requiere comprobar el entorno, usar `--check`. Para ejecutar los recorridos SQL sin inferencia ni navegador, usar `--run`.

## Alcance y resultados

- Se guarda un informe privado por ejecución en `%USERPROFILE%\.rivastock-ai-bridge\validation\integral`. Las salidas originales del proveedor y sus métricas quedan en ese directorio privado. No subirlas a GitHub.
- La revisión SQL de enseñanza usa una respuesta de trabajador sintética. La versión de documento indexada y la vinculación de Skill son datos de prueba. La selección, los permisos y la revocación ejecutan las funciones SQL reales.
- La memoria usa 100 mensajes sintéticos y comprueba el cursor persistido, conflictos, edición y llegada tardía. La cola comprueba reclamación y vencimiento de una reserva, cambio de versión y pausa mediante SQL. Faltan procesos concurrentes y recuperación real del trabajador.
- La prueba de automatizaciones invoca el trabajador SQL con activación de prueba. La disponibilidad y ejecución real de `pg_cron` requieren verificación independiente.
- La prueba de navegador usa el inicio de sesión y el componente real de borrador con persistencia local en Supabase. Comprueba anchos de pantalla, pero no certifica todos los medios ni todas las pantallas.
- El turno de Luna usa el trabajador real, un transporte local sin despacho y recuperación por palabras sin descargar embeddings. Verifica el contexto de foto y una sugerencia persistida. La entrega de la foto y la identidad de la variante en un canal de prueba siguen pendientes.
- El informe enumera los 100 escenarios. `passed_isolated_flow` acredita solo el alcance indicado en `scope`. Todos mantienen `integral_status: pending` hasta completar y revisar el recorrido correspondiente. No se debe promover la rama a producción con estos resultados parciales.

El código devuelve 1 si falla una comprobación solicitada o falta infraestructura. Devuelve 2 si los recorridos ejecutados pasan pero aún queda aceptación integral pendiente. Consultar `environment.reason`, `provider.status` y los resultados por escenario en el informe. Si la detención de Supabase falla, el informe conserva la ruta del directorio temporal para revisar y detener únicamente ese proyecto. No usar `supabase stop --all`.

## Cierre pendiente

Para cerrar la matriz se necesitan recorridos con una sesión real autorizada, persistencia y recuperación tras reinicio, edición y olvido de memoria, revisión de enseñanzas y Skills, acciones confirmadas y delegación con permisos cambiantes. También faltan pruebas de concurrencia y reintentos, adjuntos privados y entrega de la variante correcta en un canal de prueba aislado. El calendario y la recuperación deben comprobarse con el programador real. Registrar por escenario la revisión de código, el alcance y la evidencia sin publicar respuestas ni métricas privadas del proveedor.

## Evidencia de la revisión aislada

La [CI 52654496071](https://github.com/Rivas2302/RivaStock/actions/runs/52654496071) verificó el código de `4386214df25ed1add608deef17b788272dd31972`. El trabajo de Supabase ejecutó 70 recorridos parciales con PostgreSQL y Auth locales y Chromium real. Los siete trabajos de CI aprobaron, incluidos aplicación, Bridge y navegador en Windows y Linux. La ejecución completa del procedimiento PowerShell con Docker Desktop y una sesión real de Luna sigue pendiente en una PC Windows.

Se verificaron la revisión y restauración de enseñanzas, la importación idempotente, el selector de Skills con vectores sintéticos, el aislamiento entre negocios, la memoria persistida, el catálogo, la revalidación del trabajador, la confirmación de acciones y la revocación de la delegación. Las pruebas de automatización usan activación de fixture y llaman al programador SQL directamente. Los datos de prueba y las respuestas del trabajador de enseñanza son sintéticos. No se ejecutó inferencia real en CI.

La migración aditiva `20261229000500_ai_teaching_worker_result_qualification.sql` corrige una referencia ambigua que impedía reclamar simulaciones de enseñanza. Su regresión reproduce el error 42702 y comprueba el resultado corregido en PostgreSQL WASM. Las migraciones aditivas de permisos de productos y búsqueda de modelos cortos también forman parte de la rama. Ninguna fue aplicada a producción.

Los 30 escenarios sin recorrido aislado registrado son 13–20, 34, 36, 39, 43, 47, 49, 52, 58–60, 77, 81 y 85–94. Los 70 restantes tienen evidencia parcial según el alcance registrado en el código del ejecutor. Los 100 mantienen la aceptación integral pendiente.

### Ejecución y cierre en Windows

En una copia limpia y actualizada de la rama, con Git, Node 24 y Docker Desktop en modo Linux, ejecutar desde la raíz

```powershell
.\scripts\windows\validate-ai-integral.ps1
```

El procedimiento instala las dependencias fijadas y Chromium, crea Supabase descartable y solicita las pruebas de Luna con una sesión local autorizada. El primer arranque puede descargar imágenes y dependencias. Para comprobar únicamente el entorno, agregar `-CheckOnly`. Para ejecutar sin inferencia, agregar `-SkipLuna`. Los resultados privados quedan fuera del repositorio, bajo `%USERPROFILE%\.rivastock-ai-bridge\validation\integral`. No compartir respuestas ni credenciales.

El código de salida 1 indica bloqueo o fallo. El código 2 indica que los recorridos solicitados terminaron y aún falta aceptación integral. La batería semántica contempla 23 consultas al proveedor y un control determinista, además del turno del trabajador aislado. Puede consumir cuota de Luna. Revisar las respuestas y métricas privadas antes de registrar evidencia.

### Docker Desktop y enlace de puertos en Windows

El hallazgo `nonlocal_port_binding` puede aparecer aunque la red personalizada muestre `com.docker.network.bridge.host_binding_ipv4=127.0.0.1`. Docker Desktop para Windows puede publicar los puertos de Supabase en `0.0.0.0` y `[::]` pese a esa opción. El ejecutor conserva la comprobación de cada puerto y aborta ante cualquier dirección que no sea `127.0.0.1` o `::1`.

Antes de ejecutar Supabase, el lanzador crea una red vacía de diagnóstico, sin contenedores ni puertos publicados, y comprueba el valor efectivo de Docker para redes nuevas. Si no es `127.0.0.1`, conserva los bytes originales de `%USERPROFILE%\.docker\daemon.json`, combina `default-network-opts.bridge.com.docker.network.bridge.host_binding_ipv4=127.0.0.1`, reinicia Docker Desktop y vuelve a comprobar una red vacía. No cambia la opción `ip`, no agrega reglas de firewall y no permite continuar si Docker no aplica el valor.

Para evitar interrumpir otros proyectos o iniciar contenedores detenidos automáticamente, el lanzador no reinicia Docker si detecta contenedores activos o una política de reinicio configurada. En esos casos se detiene antes de crear Supabase con `docker_restart_would_interrupt_running_containers` o `docker_restart_could_restart_existing_containers`. También falla cerrado si no puede verificar el contexto Linux, crear y eliminar la red de diagnóstico, reiniciar Docker o confirmar el valor efectivo.

Después de que Supabase se detiene, se restaura el archivo original byte por byte. Si ya no hay contenedores activos, Docker se reinicia para restaurar también el valor en memoria. Si apareció otro contenedor durante la prueba o el reinicio de restauración falla, el archivo queda restaurado y el valor efectivo continúa en loopback, que es más restrictivo, hasta el próximo reinicio normal de Docker. El lanzador lo informa y no oculta un error de limpieza. Un journal de recuperación queda en `%LOCALAPPDATA%\RivaStock-AI-Validation\docker-loopback-recovery.json` solo si se interrumpe la restauración. En la siguiente ejecución se recupera antes de iniciar Supabase, sin sobrescribir una configuración que haya cambiado externamente.

La batería no repite las 23 consultas de Luna ni los 41 casos de memoria ya informados como aprobados desde Windows. Ese resultado es evidencia aportada por el usuario, no una ejecución de este entorno. La validación disponible aquí cubre el cambio de aislamiento, sus regresiones, lint y CI. La ejecución completa del lanzador con el Docker Desktop de la PC y la aceptación integral aún necesitan su resultado real.

Para cerrar quedan los recorridos de referencias conversacionales reales, presupuestos y continuación de catálogo, políticas y búsqueda con tiempos reales, sesiones y roles, concurrencia y recuperación del trabajador, medios privados, y un canal de prueba sin destinatarios reales. También se requiere verificar el calendario con el programador real y revisar la entrega de las acciones y automatizaciones. El aislamiento bloquea los destinos externos del Supabase local. La inferencia solicitada a Luna es la única excepción prevista para el proveedor. No activar canales de clientes ni usar credenciales de producción.

## Presupuesto de catálogo

La [CI 52656758182](https://github.com/Rivas2302/RivaStock/actions/runs/52656758182) verificó en Supabase aislado el código de `24e24251a5faf8e9a1f12b11b0edd21cb52dff74`. Aprobaron 71 recorridos parciales y Chromium. La migración aditiva `20261229000600_ai_catalog_budget_notice.sql` evita que un aviso de búsqueda anterior al filtro incluya productos fuera del presupuesto. Se comprobó el límite inclusivo y la eliminación del aviso mediante la regresión SQL y el contexto real del trabajador.

Los 29 escenarios sin recorrido aislado registrado son 13–20, 36, 39, 43, 47, 49, 52, 58–60, 77, 81 y 85–94. La aceptación integral de los 100 sigue pendiente.

## 2026-12-29 · Resultado actualizado

La [CI 52658038421](https://github.com/Rivas2302/RivaStock/actions/runs/52658038421) aprobó 7/7 trabajos sobre `5b68bc7b9d74ef71e901c383b3d0fea377a34aed`. Se añadieron comprobaciones de reapertura y revalidación de borradores comerciales en Supabase local. Son 72 recorridos parciales. Quedan sin recorrido aislado registrado 13–20, 36, 39, 43, 47, 49, 52, 58–60, 77, 81 y 85–93.

La aplicación y el Bridge pasaron en Windows y Linux. Todavía falta ejecutar el procedimiento completo en Windows con Docker Desktop y Luna real. La aceptación integral de los 100 escenarios sigue pendiente.

## 2026-12-29 · Resultado actualizado de CI

La [CI 52662817314](https://github.com/Rivas2302/RivaStock/actions/runs/52662817314) aprobó 7/7 trabajos sobre `d3e6d8d6ebbf92b4d9d26b8e19b04642c206807d`. Supabase aislado y Chromium verificaron 74 recorridos parciales. Los escenarios 39 y 43 comprueban el precio oculto y las 45 enseñanzas incluidas en el prompt, respectivamente.

Quedan sin recorrido aislado registrado 13–20, 36, 47, 49, 52, 58–60, 77, 81 y 85–93. Los 100 siguen pendientes de aceptación integral. La ejecución completa de Windows con Docker Desktop y Luna real continúa pendiente.

## Cierre desde una copia independiente en Windows

Desde PowerShell, ejecutar el lanzador de esta rama. Se crea un clon nuevo fuera de los repositorios existentes, bajo `%LOCALAPPDATA%\RivaStock-AI-Validation`. Se conserva para revisar el resultado. El lanzador nunca actualiza la carpeta de trabajo actual.

```powershell
.\scripts\windows\close-ai-isolated.ps1
```

Para validar el arreglo Docker sin repetir las respuestas reales de Luna que ya aprobó Kevin, usar el clon independiente y omitir únicamente la batería del proveedor:

```powershell
.\scripts\windows\close-ai-isolated.ps1 -SkipLuna
```

Este modo conserva el preflight de Docker local, Supabase descartable, los 100 recorridos parciales, navegador y programador. No requiere `auth.json` ni hace llamadas a Luna. El código 2 sigue indicando que los recorridos disponibles pasaron, pero la aceptación integral permanece pendiente.

Se requiere Git, Node.js 24 con npm y Docker Desktop iniciado en modo Linux. Una sesión autorizada de Codex Bridge solo es necesaria sin `-SkipLuna`. Cuando se usa Luna, la sesión debe existir en `%USERPROFILE%\.rivastock-ai-bridge\codex\auth.json` o en el directorio indicado por `AI_BRIDGE_CODEX_HOME`. El lanzador comprueba el contexto local de Docker y, si corresponde, la sesión, clona la rama, comprueba el commit base, instala las dependencias con el lockfile y Chromium y ejecuta el validador en un proceso con variables de entorno limitadas. Supabase CLI se ejecuta desde npm. La preparación puede descargar dependencias e imágenes. Luna utiliza la sesión autorizada y puede consumir cuota.

Para elegir un destino nuevo fuera de otro repositorio o comprobar solamente el entorno

```powershell
.\scripts\windows\close-ai-isolated.ps1 -Destination 'C:\RivaValidation\cierre-01'
.\scripts\windows\close-ai-isolated.ps1 -CheckOnly
```

`-CheckOnly` también crea un clon independiente e instala las dependencias de la aplicación. El resultado completo se guarda fuera del repositorio en `%USERPROFILE%\.rivastock-ai-bridge\validation\integral`. Código 0 indica preflight correcto, 1 indica bloqueo o fallo y 2 indica que pasaron los recorridos solicitados pero queda aceptación integral pendiente. Los resultados privados de Luna no deben publicarse. El procedimiento no envía mensajes ni despliega.

## Resultado de la revisión de cierre

La [CI 52669494395](https://github.com/Rivas2302/RivaStock/actions/runs/52669494395) aprobó 7/7 trabajos sobre `d1ccec850fb6222f44d750d2200ca4decb08d12b`. El resumen del trabajo `isolated-supabase` informa `passed: 100`, `browser: passed_isolated_flow` e `integral_acceptance: false`. Esto acredita los alcances parciales de la matriz. La CI Windows ejecutó las suites y analizó la sintaxis de ambos lanzadores. La ejecución completa de Docker Desktop y Luna se reserva para una PC Windows con sesión autorizada.

El ejecutor prepara los archivos locales de OCR antes de iniciar Vite. La prueba de micrófono usa un dispositivo virtual, denegación explícita de Chromium y un reconocimiento sustituido. La prueba de almacenamiento privado usa archivos generados y una transcripción de prueba. Los recorridos de entrega no usan canales externos. La revisión posterior del despachador usa un transporte inyectado que devuelve timeout y HTTP 429.

Para ejecutar el cierre con la copia independiente, descargar el lanzador de la rama desde [GitHub](https://github.com/Rivas2302/RivaStock/blob/feat/ia-unificada-luna/scripts/windows/close-ai-isolated.ps1) y ejecutarlo desde su ubicación. Requiere permisos normales para clonar, instalar paquetes y usar Docker Desktop. El clon conserva el resultado para inspección. La autenticación real se comprueba al ejecutar la batería de Luna. Si falta la sesión, el ejecutor registra el bloqueo y no inventa respuestas.

No promover a producción con esta evidencia. Revisar los informes privados y los casos semánticos reales antes de certificar cada escenario. La prueba de `pg_cron` y las integraciones de canal requieren un entorno de pruebas autorizado independiente.

La [CI 52670538523](https://github.com/Rivas2302/RivaStock/actions/runs/52670538523) aprobó los siete trabajos y los 100 recorridos parciales sobre `319ad22f81d941128a59fd70f2ec8bfb53db50b9`. Los fallos de transporte y el límite HTTP 429 se prueban con el despachador real y un transporte inyectado sin red.

El ejecutor también comprueba `pg_cron` en la base descartable. Si la extensión está disponible, activa una automatización de prueba desde la API, espera su ejecución programada y la pausa. Si no está disponible informa `scheduler: blocked`. Este paso no habilita cron en ningún entorno compartido.

El preflight de Luna en este entorno terminó con `bridge_home_missing` y cero evaluaciones de modelo. El preflight de Supabase informó `missing_tools: docker`. Para verificar Luna se requiere la sesión autorizada en la PC Windows y ejecutar el lanzador independiente.

Resultado del programador en la [CI 52671606232](https://github.com/Rivas2302/RivaStock/actions/runs/52671606232), sobre `d97a023bf40897a01e722f445468d37f54604cba`. El trabajo de Supabase aislado informó 100 recorridos parciales, navegador aprobado y `scheduler: passed_isolated_flow`. Se verificó una ejecución programada de stock y su pausa. La prueba semanal sigue usando el tick con hora de prueba. Luna real y el cierre completo en Windows permanecen pendientes.

## 2026-12-30 · Corrección del enlace no local en Windows

El informe de Windows aportado por Kevin registra `nonlocal_port_binding`. La red de Supabase tenía la opción de loopback, pero Docker Desktop podía publicar el mapeo en todas las interfaces. La causa se acotó al valor predeterminado del daemon para redes nuevas y al comportamiento de publicación de Docker Desktop. La solución documentada por Docker y probada como alternativa para Supabase usa `default-network-opts` en vez de confiar solo en la opción de una red individual.

El lanzador temporal de `scripts/windows/validate-ai-integral.ps1` comprueba el valor mediante una red vacía sin publicar puertos. Si hace falta, guarda y combina el `daemon.json`, comprueba que no haya contenedores activos antes de reiniciar Docker, verifica el valor efectivo y restaura el archivo original al finalizar. El ejecutor mantiene la verificación estricta de cada `HostIp`. Se añadieron pruebas para configuración inválida, preservación de valores existentes y rechazo de `0.0.0.0`, `[::]`, interfaces externas y direcciones vacías. La CI `52744616928` verificó PowerShell 5.1.

Kevin informó desde Windows 23/23 respuestas de Luna aprobadas, 41/41 pruebas de memoria offline aprobadas, cero fallos críticos y cero respuestas vacías. No se repiten esas baterías. Siguen pendientes la confirmación de la corrección en su Docker Desktop y la aceptación integral. Si se bloquea el reinicio por contenedores activos, no inicia Supabase ni modifica la configuración.

La CI `52743235149` pasó seis trabajos y falló el trabajo de aplicación Windows en la regresión de PowerShell 5.1. La prueba reveló que la salida de un arreglo JSON vacío se enumeraba como `$null`, por lo que `bridge: []` no se rechazaba. Se preserva ahora el arreglo al leer propiedades JSON y el caso fallido se incluye en el mensaje de regresión. La repetición y su resultado se documentan en el apartado siguiente. Ningún trabajo de CI inicia la validación integral en la PC de Kevin ni establece un enlace público de Docker.

### Resultado de la repetición del 30 de diciembre

La [CI 52744616928](https://github.com/Rivas2302/RivaStock/actions/runs/52744616928) terminó con 7/7 trabajos aprobados sobre `5eeafcc457d09b7b1719c81b3b2429a73ce3d70d`. La prueba de configuración corrió en Windows PowerShell 5.1 y rechazó el arreglo vacío. La suite de aplicación aprobó pruebas, lint, controles de aislamiento, build y presupuesto de rendimiento en Windows y Linux. Supabase aislado informó 100 recorridos parciales, navegador y programador descartable aprobados, con `integral_acceptance: false`.

El primer trabajo de navegador Windows tuvo un único timeout al mostrar la región de una propuesta comercial en móvil. El reintento de ese trabajo aprobó. Se registra como fallo no reproducido, no como evidencia integral. Esta CI no ejecutó Docker Desktop de la PC de Kevin. Todavía falta comprobar allí que la configuración temporal quede efectiva, que cada puerto de Supabase se enlace a localhost y que el lanzador restaure `daemon.json`. Las 23 respuestas de Luna y los 41 casos offline de memoria permanecen como evidencia aportada por Kevin y no se repitieron.

El lanzador independiente expone ahora `-SkipLuna` y no exige credenciales del proveedor al usarlo. La validación de Windows recomendada es `.\scripts\windows\close-ai-isolated.ps1 -SkipLuna`, desde un checkout que contenga el script. Crea una copia nueva, omite solo Luna y ejecuta el resto de las verificaciones aisladas. Docker Desktop real aún requiere esa ejecución desde Windows.

La [CI 52746792778](https://github.com/Rivas2302/RivaStock/actions/runs/52746792778) aprobó 7/7 trabajos sobre `5f6a74a45f942a61a5c112a1966b95739067c044`. Analizó el lanzador con el nuevo parámetro y aprobó las suites de aplicación, navegador, trabajador y Supabase aislado. Esta ejecución tampoco valida el daemon de Docker Desktop de la PC ni inicia Luna.

## Inicio de Docker Desktop y ProgramData

La captura posterior mostró un error de resolución de `ProgramData` al arrancar Docker Desktop. El entorno limitado del lanzador omitía variables de carpeta de Windows. El validador recupera las variables ausentes desde la carpeta conocida y comprueba que exista antes de tocar la configuración de Docker. La regresión usa solo el entorno del proceso de prueba. La causa del fallo en la PC sigue pendiente de confirmación.

Si Docker Desktop quedó cerrado, abrilo desde el menú Inicio y esperá a que esté listo. Si vuelve a mostrar el error, comprobá en una ventana normal de PowerShell `[Environment]::GetFolderPath('CommonApplicationData')` y `Test-Path -LiteralPath $env:ProgramData`. No restablezcas Docker ni borres sus carpetas. Cuando Docker esté iniciado, ejecutá el lanzador actualizado con `-SkipLuna`.

La CI `52774657981` falló al simular la eliminación de `ProgramData` en PowerShell 5.1. La recuperación ahora consulta la variable de máquina o la ubicación registrada de `Common AppData` en Windows si .NET devuelve una ruta vacía. La lectura no modifica el registro. La [CI 52775921151](https://github.com/Rivas2302/RivaStock/actions/runs/52775921151) aprobó 7/7 trabajos, incluida la regresión de PowerShell 5.1, sobre `eb86a16e33e0dcfc7983a5e7160ba16a3a7e8879`. Docker Desktop de la PC sigue pendiente de validación.

## 2026-12-30 · Publicación local sin cambiar Docker Desktop

El diagnóstico de Windows informó `docker_loopback_setup_failed` y confirmó la recuperación íntegra de `daemon.json`. Queda sustituido el procedimiento histórico de modificación temporal del daemon y reinicio de Docker. El lanzador ya no escribe esa configuración ni reinicia Docker.

El ejecutor inicia un proxy privado sobre un socket Unix o una tubería con nombre local de Windows. El proxy limita las operaciones al entorno descartable y establece `HostIp=127.0.0.1` en cada publicación solicitada al motor. Rechaza publicaciones globales, redes ajenas y contenedores privilegiados. Antes de iniciar Supabase crea un contenedor descartable sin servicio de red, comprueba la configuración y los puertos efectivos, y lo elimina. Cada inicio posterior se inspecciona también antes de devolver el control al cliente. Si el motor informa un enlace no local o una red inesperada, se detiene el contenedor y se aborta. Se mantienen la auditoría de migraciones, el aislamiento de credenciales, las reglas de salida IPv4/IPv6 y las comprobaciones posteriores de red y puertos.

El lanzador reutiliza únicamente copias de validación limpias bajo `%LOCALAPPDATA%\\RivaStock-AI-Validation`, de la rama de trabajo y el remoto esperado. Solo avanza por fast-forward. Reutiliza dependencias si los manifiestos y lockfiles no cambiaron y `npm ls` confirma la instalación. Chromium se instala únicamente si falta. Si la copia no es apta se crea otra sin tocar la carpeta de trabajo del usuario.

Descargar el lanzador actualizado de la rama y ejecutar desde su ubicación

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\\close-ai-isolated.ps1 -SkipLuna
```

Se omiten las evaluaciones aprobadas de Luna y memoria. El resultado se guarda fuera del repositorio en la carpeta privada habitual. La prueba completa con Docker Desktop real requiere Windows. La prueba del transporte local se ejecuta en CI y no sustituye esa evidencia. No se certifica la aceptación integral hasta revisar los resultados reales.

### Evidencia de la publicación explícita

La [CI 52796181582](https://github.com/Rivas2302/RivaStock/actions/runs/52796181582) aprobó los siete trabajos sobre `1554570b4c0779ad0ca31f951bbd7bf9dc851d03`. El trabajo de Supabase aislado en Linux ejecutó 100 recorridos parciales, el navegador y el programador reales. El resultado mantiene `integral_acceptance=false`. Windows aprobó las pruebas de transporte por tubería local y PowerShell 5.1. Esto no acredita Docker Desktop en la PC de Kevin.

Durante la validación se corrigieron también la entrega inmediata de cabeceras de espera de Docker y la resolución de identificadores abreviados de contenedores propios al detenerlos. El cierre descarta recursos únicamente después de verificar la red y las etiquetas del proyecto. Si falla la detención normal, el informe registra la recuperación y no concede aprobación integral. Los diagnósticos del proxy contienen solo nombres fijos de recursos, métodos y códigos de estado.

Las 23 respuestas reales de Luna y las 41 pruebas de memoria offline informadas previamente se conservan como evidencia aportada desde Windows. No se ejecutaron esas baterías dirigidas durante esta corrección. Queda pendiente ejecutar el lanzador actualizado con Docker Desktop real y `-SkipLuna` en Windows.
