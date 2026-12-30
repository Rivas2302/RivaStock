# Respaldo y despliegue de IA unificada

## Estado y límites

Este procedimiento prepara una publicación futura. No autoriza fusionar, migrar, publicar ni activar producción. Cada operación requiere autorización expresa del propietario. No usar staging compartido para ensayos ni enviar mensajes a clientes.

El informe de actualización incremental de Supabase aislado `6b014ef6-0ccf-484f-ab5a-61459e7eb106.json` corresponde a `77a21ba`, aprobado según la verificación de Astra comunicada por el usuario. Conservar el original privado. Los resultados anteriores de Luna, memoria, navegador y aceptación se reutilizan.

## Certificación del Bridge

El primer ensayo Windows detectó que el worker podía mantener abierto el IPC tras rechazar el inicio y bloquear la reversión. Se corrigió el cierre del IPC y pasó la regresión del worker real en Linux. La certificación Windows de la corrección requiere una nueva ejecución aprobada.

El workflow `ai-bridge-signed-windows.yml` ejecuta el ensayo dirigido en Windows hospedado y descartable. Instala el paquete anterior real de la referencia `9642728`, prueba la actualización firmada a 2.4.31, fuerza un fallo de inicio para comprobar la reversión, reintenta, reinicia y desinstala conservando el estado local. Comprueba los accesos de inicio y su limpieza. El transporte y el vínculo son de prueba y no llaman a servicios reales.

La firma de este ensayo usa una clave efímera de prueba. Para aprobar el artefacto de distribución, verificar por separado su manifiesto Ed25519 con la clave pública de confianza del propietario, su versión, tamaño y SHA-256. Conservar el artefacto anterior firmado y su manifiesto en un lugar restringido. No copiar claves privadas al repositorio ni a los informes. No publicar paquetes de prueba.

## Antes de una publicación autorizada

1. Confirmar el SHA candidato, la punta actual de main, la versión realmente publicada de web, Edge y Bridge y la identidad del proyecto Supabase de destino. Revisar diferencias concurrentes. Comparar definiciones del historial real con las migraciones previstas. La referencia Git `9642728` del ensayo no acredita la versión de producción. Si la base difiere, detener y ensayar desde la versión real en un entorno aislado.
2. Revisar los informes dirigidos y el resultado Windows. Confirmar las firmas y compatibilidad de los artefactos finales. Preparar un responsable y una ventana de cambio. Mantener desactivados los flujos nuevos y los envíos automáticos.
3. En un entorno autorizado, verificar el destino antes de ejecutar `npm run backup:db -- --with-storage`. Exigir `verification: "passed"` para PostgreSQL y Storage. Guardar el respaldo y el manifiesto fuera del repositorio con acceso restringido. Comprobar una restauración en una instancia aislada, incluidas tablas, permisos, objetos y sus huellas. Si falla, detener la publicación.
4. Registrar el identificador del respaldo, el SHA, versiones, huellas y resultados sin credenciales. Confirmar una ruta de reversión compatible y conservar los artefactos anteriores.

## Publicación posterior a la autorización

1. Seguir AGENTS.md. Publicar únicamente desde main ya enviado a GitHub. No ejecutar migraciones ni despliegues desde una rama o carpeta local.
2. Aplicar solo las migraciones aditivas revisadas y reconciliadas, en orden de dependencias. No reparar el historial ni sincronizar todo a ciegas. Comprobar permisos, RLS, lectura con la versión compatible y registros de auditoría.
3. Publicar las funciones y la aplicación compatibles con ambos esquemas según el inventario revisado. Verificar versiones y salud. Distribuir únicamente el Bridge firmado y comprobar el vínculo y la negociación de capacidades. Mantener la atención automática apagada.
4. Registrar por separado publicación y activación. Solicitar autorización adicional para un piloto por negocio. Ante cruces de datos, operaciones indebidas, precios sin respaldo o duplicados, detener la expansión y aplicar la recuperación.

## Recuperación y reversión

Pausar los flujos afectados y nuevos trabajos. Conciliar tareas y entregas ambiguas sin reenviar automáticamente. Mantener atención humana. Durante una activación pendiente, el supervisor recupera la versión anterior. Para una versión ya confirmada, utilizar un artefacto firmado compatible y el procedimiento de reversión autorizado. No desactivar la verificación de firmas ni editar el puntero de versión en caliente.

Conservar el esquema aditivo, los permisos y la auditoría. Volver a la aplicación y funciones compatibles verificadas. No restaurar el respaldo encima de ventas posteriores. Si la recuperación de datos es imprescindible, restaurar primero en una instancia aislada y conciliar los cambios posteriores antes de decidir cualquier acción sobre producción.

Verificar salud, lectura por negocio, permisos, colas y ausencia de duplicados. Registrar el incidente y las versiones. Reactivar solo con autorización y después de verificar el estado.
