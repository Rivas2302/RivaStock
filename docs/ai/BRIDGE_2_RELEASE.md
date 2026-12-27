# Publicación del AI Bridge 2

## Firma de versiones

El proceso de empaquetado acepta una clave privada Ed25519 mediante
`RIVASTOCK_BRIDGE_SIGNING_KEY_BASE64` (recomendado para el entorno protegido de
Vercel) o `RIVASTOCK_BRIDGE_SIGNING_KEY_FILE` (uso local). Configurá solo una.
No guardar la clave en Git ni incluirla en el paquete o en variables públicas
de Vite. Un build de producción en Vercel falla si falta la firma.

El script `npm run package:ai-bridge` genera el paquete versionado, el manifiesto
firmado y la clave pública. La misma clave pública se incorpora al paquete para
que el lanzador la conserve como referencia de confianza. Las versiones
posteriores deben firmarse con la misma clave. La rotación requiere una
migración explícita del lanzador instalado.

Sin la clave, el empaquetado de desarrollo genera un archivo sin firma. La
instalación de producción y las actualizaciones automáticas lo rechazan.
El modo de desarrollo de Vite permite probar el instalador sin firma.

## Validación previa

1. Instalar dependencias con los lockfiles del proyecto y del Bridge.
2. Ejecutar lint, pruebas, build, perf:check y las comprobaciones del Bridge.
3. Aplicar la migración aditiva del control en staging y desplegar allí la Edge Function.
4. Vincular una PC de prueba con una cuenta de staging y verificar el aislamiento.
5. Probar inicio sin red, reconexión, dos chats, drenaje, firma inválida, rollback y desinstalación.
6. Medir ventanas visibles, foco, CPU, RAM y latencia en un entorno Windows de prueba.
7. Verificar la recuperación tras apagar la PC durante una activación.

## Transición

El primer Bridge 2 requiere una instalación manual. Cerrá la versión anterior
antes de instalar. El instalador rechaza la migración si encuentra un worker
activo y conserva las sesiones existentes. La vinculación nueva reemplaza la
credencial anterior de RivaStock.

Para producción, realizar un respaldo verificable antes de aplicar la
migración. Publicar desde main actualizado y pusheado después de aprobar las
pruebas de staging. Aplicar la migración antes de la Edge Function nueva.
Las instalaciones previas conservan su protocolo de trabajo.

La actualización automática empieza desactivada. El propietario la activa
desde Control del Bridge en RivaStock. Con esa autorización, las versiones se
consultan cada seis horas con variación aleatoria. El paquete se prepara en
otra carpeta antes de solicitar el drenaje. El lanzador conserva la versión
anterior para recuperarse de una activación incompleta.

## Desinstalación

La instalación crea en el menú Inicio un acceso llamado
`RivaStock AI Bridge - Desinstalar`. Al ejecutarlo, la primera confirmación
inicia la desinstalación; la segunda elige si conserva o elimina los datos
locales, incluidas las sesiones del proveedor. Los chats persistidos en
Supabase no se eliminan. La desinstalación conserva los datos por defecto y
borra solo directorios con la identidad del Bridge.

## Actualizador manual de instalaciones anteriores

Desde Conexion de tu PC se puede descargar el actualizador manual. Verifica el manifiesto Ed25519 y el hash del paquete, rechaza una version anterior o igual y prepara las dependencias antes de drenar el worker. Conserva los archivos originales y las credenciales del vinculo. El primer traslado confia en HTTPS; las actualizaciones administradas posteriores verifican la clave publicada y fijada en el lanzamiento. No usar en produccion hasta probar el ciclo completo en una PC de prueba. Independientemente del permiso de instalacion automatica, el lanzador consulta solo el manifiesto cada seis horas.

## Validacion en staging

Se aplico i_bridge_control solo a RivaStock_Staging_AI, despues de verificar que uth.users, i_bridge_devices, i_jobs, i_chats, i_chat_messages y storage.objects tenian cero filas. La Edge Function i-bridge quedo en version 14. Se verificaron RLS y grants: non no tiene lectura ni ejecucion del control; la RPC de solicitud es uthenticated y la sincronizacion solo service_role. No existe cuenta vinculada de staging, y el entorno de ejecucion no pudo acceder por HTTP al endpoint; por eso falta la prueba de flujo real. Produccion sigue sin migracion ni cambio de funcion. El respaldo completo permanece obligatorio antes de produccion.
