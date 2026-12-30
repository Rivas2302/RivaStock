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
