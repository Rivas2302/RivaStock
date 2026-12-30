# Respaldo y despliegue de IA unificada

## Estado y límites

Este procedimiento prepara una publicación futura. No autoriza fusionar, migrar, publicar ni activar producción. Cada operación requiere autorización expresa del propietario. No usar staging compartido para ensayos ni enviar mensajes a clientes.

El informe de actualización incremental de Supabase aislado `6b014ef6-0ccf-484f-ab5a-61459e7eb106.json` corresponde a `77a21ba`, aprobado según la verificación de Astra comunicada por el usuario. Conservar el original privado. Los resultados anteriores de Luna, memoria, navegador y aceptación se reutilizan.

## Certificación del Bridge

El primer ensayo Windows detectó que el worker podía mantener abierto el IPC tras rechazar el inicio y bloquear la reversión. Se corrigió el cierre del IPC. La regresión del worker real y el chequeo de tipos aprobaron en Linux. La [ejecución Windows 52826191966](https://github.com/Rivas2302/RivaStock/actions/runs/52826191966) aprobó sobre `8d5bc88`. El ensayo instaló 2.4.2, revirtió tras el fallo de inicio de 2.4.31, reintentó la actualización firmada, reinició y desinstaló conservando el estado. También comprobó la limpieza de accesos de inicio. No accedió a producción.

El SHA-256 del paquete de prueba firmado fue `0642e65546a7e69719efa61c1cfcf939f7e50b7e2724e384ac718b8bae12a4ae`. La clave fue efímera y el transporte estuvo simulado. El SHA identifica solo ese paquete de prueba.

El workflow `ai-bridge-signed-windows.yml` ejecuta el ensayo dirigido en Windows hospedado y descartable. Instala el paquete anterior real de la referencia `9642728`, prueba la actualización firmada a 2.4.31, fuerza un fallo de inicio para comprobar la reversión, reintenta, reinicia y desinstala conservando el estado local. Comprueba los accesos de inicio y su limpieza. El transporte y el vínculo son de prueba y no llaman a servicios reales.

La firma de este ensayo usa una clave efímera de prueba. Para aprobar el artefacto de distribución, verificar por separado su manifiesto Ed25519 con la clave pública de confianza del propietario, su versión, tamaño y SHA-256. Conservar el artefacto anterior firmado y su manifiesto en un lugar restringido. No copiar claves privadas al repositorio ni a los informes. No publicar paquetes de prueba.

Con los archivos definitivos obtenidos por el canal autorizado, ejecutar el verificador sin acceso a producción. La clave pública debe proceder de una fuente de confianza independiente del paquete.

```powershell
node scripts/verify-ai-bridge-release.mjs "C:\ruta-privada\rivastock-ai-bridge-manifest.json" "C:\ruta-privada\rivastock-ai-bridge-2.4.31.tgz" "C:\ruta-de-confianza\bridge-public-key.pem" 2.4.31
$LASTEXITCODE
```

El código 0 valida la firma, el tamaño, SHA-256, identidad, versión y clave pública incluida. El código 1 indica fallo y el 2 un uso incorrecto. Guardar la huella del artefacto autorizado. El verificador no instala ni publica.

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
