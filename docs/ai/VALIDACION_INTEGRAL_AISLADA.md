# Validación integral aislada de IA

El ejecutor prepara una instancia local descartable de Supabase con un identificador único, puertos libres y todas las migraciones del repositorio. Crea dos negocios ficticios y verifica un marcador aleatorio antes de acceder a los datos. Los clientes rechazan destinos externos y redirecciones. El navegador solo puede acceder a la aplicación y al Supabase locales. No se configura ningún canal de envío.

## Preparación en Windows

Usar una copia limpia de `feat/ia-unificada-luna` con Node 24, Docker Desktop en modo Linux, Supabase CLI y Git. Docker debe usar un contexto local. La CLI puede descargar imágenes durante la preparación. Para Luna se requiere la sesión autorizada del Codex Bridge y su directorio local de Codex. Si se usa una ubicación distinta, establecer `AI_BRIDGE_CODEX_HOME`. No copiar claves al repositorio.

```powershell
git switch feat/ia-unificada-luna
git pull --ff-only
npm ci
npm --prefix tools/rivastock-ai-bridge ci
npx playwright install chromium
docker context inspect
supabase --version
npm run test:ai-isolated -- --check
npm run test:ai-isolated -- --run --luna --browser
```

El último comando solicita la batería de atención con el proveedor real y un turno adicional del trabajador contra el Supabase local. Puede consumir cuota de Luna. El ejecutor de atención hace una consulta previa y, si responde, las 23 consultas de proveedor y un control automático. La batería de memoria temporal ya validada no se repite. Si solo se requiere comprobar el entorno, usar `--check`. Para ejecutar los recorridos SQL sin inferencia ni navegador, usar `--run`.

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
