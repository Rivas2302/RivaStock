# AI Bridge 2 — Estado de ejecución

## Referencia y alcance

- El PR #30 se armó desde el `main` confirmado `a14814409a2c9b50251521d6f78022ef49f64005`; conserva los cambios recientes de omnicanal y Zernio.
- La carpeta original conservó sus cambios locales. La implementación se trabajó aislada en `C:\workspace\RivaStock-bridge2-20261226-isolated`.
- No se modificaron instalaciones reales, sesiones, tareas programadas ni producción.

## Auditoría

| Tarea | Archivos y resultado | Verificación y límite | Siguiente paso |
| --- | --- | --- | --- |
| B0.1 | Worker, proveedores, lanzadores y tareas de Windows revisados | Inspección de código. CIM fue denegado en este entorno | Inventario de procesos en Windows de prueba |
| B0.2 | Sin medición real de CPU, foco o latencia | No hubo acceso al entorno de prueba necesario | Medir antes y después en Windows |
| B0.3 | Revisados actualizador y empaquetado anteriores | El script anterior reemplaza archivos activos antes de instalar y carece de firma | Validar el reemplazo en staging |

## Implementación

| Tarea | Archivos principales | Resultado y pruebas | Pendiente |
| --- | --- | --- | --- |
| B1.1–B1.5 | `windows/bridge-launcher.mjs`, `configure-startup.ps1`, `src/lib/aiBridgeInstaller.ts` | Lanzador WScript, instalación por versiones, bloqueo y configuración preservada. Prueba aislada de instalación y desinstalación aprobada | Inicio de sesión, migración desde el Bridge anterior y foco real |
| B1.6 | `src/index.ts`, `src/client.ts`, `src/workMonitor.ts` | Drenaje por IPC, clasificación de autorización y reintentos progresivos | Probar suspensión, red y fallos reales |
| B1.7 | `scripts/install-daily-backup-task.ps1`, `install-rivastock-extension-updater.ps1`, `run-powershell-hidden.vbs` | Nuevas instalaciones usan un iniciador oculto. Analizador de PowerShell sin errores | Las tareas existentes no se cambiaron. Verificar en Windows de prueba |
| B1.8 | `windows/bridge-launcher.mjs`, `configure-startup.ps1`, `BridgeControlPanel.tsx` | Inicio incluye acceso directo de desinstalación; conserva datos por defecto y pide confirmación adicional para borrarlos. Pruebas con rutas con espacios, datos conservados/borrados, archivos ajenos y repetición aprobadas | Verificar accesos directos COM y clic en Windows aislado |
| B2.1–B2.4 | `src/index.ts`, `workMonitor.ts`, `workspace.ts` | Caché de biblioteca durante cinco minutos, invalidación por evento y escritura solo ante cambios. Prueba de archivos sin cambios aprobada | La descarga sigue siendo completa cuando cambia la biblioteca. Medir latencia y validar prioridad bajo carga |
| B2.5–B2.6 | `src/knowledge/embed.ts`, lanzador y panel | Carga diferida del modelo, lotes según perfil y rotación de registros. Sin cambios al modelo de IA elegido | Medir consumo y validar liberación de memoria |
| B3.1–B3.3 | `windows/update-core.mjs`, `scripts/package-ai-bridge.mjs` | Ed25519, SHA-256, límites y rechazo de rutas y enlaces. Pruebas de firma, alteraciones y extracción aprobadas. Se verificó un paquete real firmado con clave efímera | Configurar una clave de publicación permanente y custodiarla fuera del repositorio |
| B3.4-B3.6 | Lanzador, Edge Function y migración de control | Preparación separada, reserva de actualización, drenaje, período de salud, reversión y aplazamiento. La actualización automática queda apagada hasta que el propietario la active en RivaStock | Validación de actualización completa, corte eléctrico y recuperación en Windows |
| B4.1-B4.4 | `BridgeControlPanel.tsx`, `src/lib/aiBridge.ts`, Edge Function y migración | Estado, pausa, detención, reinicio, telemetría, eventos e historial. Actualizaciones automáticas opt-in. Pruebas de render y SQL con PGlite aprobadas | Validar autorización y comunicación de punta a punta en staging |
| B4.5 | `BridgeControlPanel.tsx` | Diseño adaptable y etiquetas accesibles en el código | Revisión visual real en 360, 375, 390 y 412 px, tablet y escritorio |

## Verificaciones y bloqueos

| Tarea | Resultado | Problemas y siguiente paso |
| --- | --- | --- |
| B5.1 | 19 pruebas dirigidas: UI/migración (8), Bridge launcher/updater (8), caché incremental (1) y packer/control (2) | Pasan firma, hash, versión, duplicado, preparación fallida con preservación de versión anterior, rutas con espacios, conservación/borrado, protección y repetición. No se ejecutaron arranque de sesión, foco, suspensión o corte eléctrico reales |
| B5.2 | Sin comparación de rendimiento real | No hay evidencia para afirmar CPU menor a 0,5 %, p95 menor a 2 s o reconexión menor a 10 s |
| B5.3 | `check:no-secrets`, pruebas específicas del panel y PGlite aprobados | Lint/typecheck no pasan con las dependencias incompletas de este entorno; la app también muestra un diagnóstico TS en `publicCatalog.ts` |
| B5.3 | App suite: 32 archivos fallidos/232 pasados; 26 casos fallidos/1355 pasados/18 omitidos | El build se detiene porque falta `tesseract.js/dist/worker.min.js`; no se pudo verificar un build completo |
| B5.3 | Bridge suite completa y typecheck bloqueados por dependencias y `EPERM` al crear symlinks | Las 9 pruebas dirigidas de launcher/updater pasan; no afirmar que la suite completa pase |
| B6 | PR #30 Preview de Vercel: Ready. Producción sin cambios | El respaldo automático de CLI falló por timeout. Staging se verificó vacío por SQL y se usó para validar migración aditiva y Edge Function v14; producción no se modificó |
| B6 | Firma permanente configurada y paquete firmado verificado | Migración y Edge Function validadas solo en staging; falta prueba HTTP desde entorno con conectividad y flujo con cuenta de staging |

## Informe final

1. Se detectaron reemplazos en caliente sin firma, escrituras repetidas y ausencia de supervisión integral.
2. Los iniciadores PowerShell, tareas programadas, npm y procesos de proveedores eran posibles fuentes de ventanas. El origen real no se confirmó.
3. Se prepararon lanzador silencioso, versiones separadas, verificación criptográfica, drenaje, recuperación y panel.
4. La versión de código preparada es 2.2.0.
5. Pasaron 19 pruebas dirigidas indicadas en la tabla.
6. Las suites completas no pasaron en este entorno; sus errores incluyen dependencias ausentes y permisos de symlink.
7. No hay mediciones reales comparables de rendimiento.
8. Las actualizaciones automáticas requieren paquete firmado, Bridge 2 instalado y activación explícita en RivaStock.
9. Instalador y desinstalador se probaron en carpetas temporales con espacios. Inicio, accesos directos y foco reales siguen pendientes.
10. Vercel Preview está listo; no se desplegó nada a producción.
11. Quedan respaldo verificable, migración/prueba staging, clave permanente y validación Windows. Ver la guía de publicación.
12. La documentación está en `docs/ai/BRIDGE_2_EXECUTION_PLAN.md`, `BRIDGE_2_STATUS.md` y `BRIDGE_2_RELEASE.md`.

## Revalidacion 27/12/2026

- La clave Ed25519 permanente esta configurada como secreto de build de Vercel Production, con copia protegida fuera de Git. Se verificaron firma e integridad de un paquete generado con esa clave. No se publico.
- La deteccion de versiones firmadas funciona sin autorizar instalaciones; la instalacion automatica sigue desactivada por defecto. La solicitud manual se mantiene si el worker esta ocupado.
- El actualizador heredado verifica firma, hash, origen y version; prepara dependencias en una carpeta temporal y solo luego solicita la reserva. No reemplaza los archivos originales ni fuerza el cierre. La migracion inicial confia en el origen HTTPS; despues se usa la clave fijada en el paquete. El recorrido de migracion y restauracion real sigue pendiente en Windows aislado.
- El panel permite descargar el actualizador manual y no renderiza la credencial de vinculo en pantalla.
- 11 pruebas Node de control SQL, empaquetado, lanzador y actualizacion aprobadas; verificador heredado (5 escenarios) aprobado; 2 pruebas UI del panel aprobadas. El analizador PowerShell no mostro errores.
- Se copiaron dependencias disponibles desde la copia original sin modificarla. El test global de la app arrojo 1355 aprobadas, 26 fallidas, 18 omitidas, con 32 archivos fallidos; lint/typecheck y build siguen fallando por dependencias ausentes y diagnosticos de otros modulos. No se atribuyen todos los fallos a la red.
- La CLI de Supabase no consigue preparar la conexion del respaldo; ENOTFOUND para api.supabase.com y registry.npmjs.org desde la sesion. El script ahora clasifica la causa sin imprimir tokens ni salida cruda. No se hizo ninguna migracion, ni siquiera en staging, ni se modifico la instalacion real.
- Estado: NO LISTO PARA DESPLEGAR. Falta respaldo verificado, pruebas completas y validacion de migracion/recuperacion/arranque de sesion Windows y staging.
- Suite completa Bridge: 143 aprobadas, 5 fallidas, 1 omitida (149). La prueba de eliminacion de sesion seleccionada paso al repetirla en una ruta temporal normal con espacios; las pruebas de enlaces simbolicos siguen bloqueadas por EPERM y dos suites tienen dependencias ausentes.

- En staging: tabla i_bridge_control con RLS activo; anon no puede leer ni invocar RPC de propietario; authenticated puede solicitar control y service_role sincronizar. El linter global muestra advertencias SECURITY DEFINER de 65 funciones, incluida la RPC protegida de propietario; no reporta como anon el nuevo control. El request HTTP desde este entorno no pudo ejecutarse por bloqueo de red.

## Revalidación de lanzamiento del 27/12

- El respaldo se intentó contra `nkfqhuqrgrpfufdymkcr` en un directorio aislado. La CLI agotó el tiempo al preparar la conexión. La resolución DNS de `api.supabase.com`, `registry.npmjs.org` y `github.com` falló desde el entorno local. No se obtuvo un respaldo nuevo verificable.
- El respaldo local más reciente identificado es del 30/11 y su manifiesto de Storage indica producción. Su antigüedad impide usarlo como respaldo actual. No se modificó producción.
- Se agregó una comprobación que rechaza un proyecto vinculado diferente del solicitado antes de iniciar el respaldo. La prueba de regresión pasó.
- La instalación con los lockfiles desde la caché local completó ambas dependencias. El build pasó. Las dos incidencias de TypeScript de la app también se reproducen en `main`. La comprobación de rendimiento excede presupuestos en ambas ramas. Se cargó el panel del Bridge bajo demanda para reducir su costo inicial.
- Las pruebas dirigidas de control, firma, actualizador y migraciones pasaron. Cuatro pruebas SQL que agotaron el tiempo bajo carga pasaron al ejecutarse secuencialmente. La suite general conserva fallos preexistentes.
- La CI de Windows reveló un fallo en la validación de rutas de sesiones. Se corrigió usando una raíz canónica y conservando las comprobaciones de enlaces. El worker pasó en Windows y Linux en la ejecución posterior.
- Producción conserva `ai-bridge` v32, sin `ai_bridge_control`. Staging conserva v14. Hay un vínculo activo en producción y ningún heartbeat en los últimos cinco minutos. No se instaló una versión en la PC real.
- El lanzamiento sigue pendiente de un respaldo actual verificado, del flujo real de staging y de la coordinación de migración y despliegue. Los checks de Preview no constituyen una publicación en producción.
