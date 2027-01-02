# Memoria de clientes en la bandeja omnicanal

## Alcance

La memoria automática utiliza el Bridge y Luna para interpretar mensajes entrantes y salientes. Conserva un resumen por conversación y genera notas privadas con referencia al mensaje. Los datos permanentes se guardan por cliente de CRM únicamente cuando existe un vínculo confirmado. Una conversación sin vínculo conserva su resumen y sus notas. No se infieren vínculos por nombre o teléfono.

La función respeta la configuración existente de memoria de clientes. Está desactivada hasta que el negocio la habilita. Al desactivarla se borran los hechos y resúmenes automáticos del negocio, se cancelan trabajos y se invalidan respuestas pendientes dependientes de la memoria. Las notas privadas se conservan para su gestión por el operador.

## Funcionamiento

- Los mensajes generan trabajos persistentes por conversación. Al habilitar la memoria se encolan también las conversaciones existentes del negocio. El Bridge los procesa con Luna cuando no hay respuestas pendientes. Si llega un turno, la extracción se interrumpe y se difiere sin consumir reintentos. Las respuestas pueden usar la última memoria disponible mientras se procesa un mensaje nuevo.
- Cada trabajo tiene una reserva y una generación. Los mensajes nuevos invalidan reservas antiguas. Los fallos se reintentan con espera creciente y pueden reintentarse desde el panel.
- Los hechos requieren evidencia textual y un cliente vinculado. Las notas tienen categoría, estado, origen y referencia al mensaje. El operador puede corregir, fijar, resolver o eliminar notas y corregir u ocultar hechos.
- Las correcciones humanas quedan protegidas. Los cambios se registran en el historial del contacto. La memoria entregada al generador de respuestas excluye las notas internas. Los datos comerciales vigentes y las tarifas se consultan en las herramientas existentes.
- Las conversaciones y los datos se delimitan por negocio. La lectura del panel requiere permisos de bandeja y las operaciones de escritura permisos de edición. El acceso a datos del CRM requiere además permiso de lectura de clientes. Las tablas nuevas no permiten acceso directo desde el cliente.

## Verificación local

Desde la raíz del repositorio, con Node 24 y las dependencias de la aplicación instaladas:

```sh
node --test scripts/test-omni-customer-intelligence.mjs scripts/test-omni-customer-extraction.mjs
node scripts/test-omni-customer-worker.mjs
npx playwright install chromium
node scripts/test-omni-customer-ui.mjs
```

Las pruebas usan PostgreSQL embebido con un esquema mínimo, datos sintéticos, un proveedor simulado para el worker y RPC simuladas para la interfaz. Las pruebas también ejecutan el normalizador real de Zernio con eventos sintéticos de WhatsApp, Instagram y Messenger. La prueba visual cubre escritorio claro y móvil oscuro. Estas pruebas no sustituyen una migración sobre una copia completa ni una prueba con el proveedor real.

La prueba del proveedor usa el SDK de Codex y la sesión local ya autenticada. Instalar las dependencias del Bridge con `npm ci --prefix tools/rivastock-ai-bridge` y ejecutar con Node 24, usando un `CODEX_HOME` autorizado. No incluir credenciales en comandos, archivos versionados ni registros.

```sh
node scripts/test-omni-customer-luna.mjs
```

El script usa únicamente datos ficticios y no envía mensajes. Si el SDK está instalado en otra ubicación, `CODEX_SDK_MODULE` admite la ruta absoluta al módulo. Un fallo del proveedor debe quedar registrado como validación pendiente.

## Preparación y publicación

1. Revisar la migración contra una copia aislada y actualizada del esquema de producción, incluyendo las funciones semánticas y las políticas existentes. Respaldar y comprobar la restauración antes de aplicar cambios en producción.
2. Ejecutar las pruebas locales y la prueba con Luna real. En un entorno de prueba actualizado, verificar dos conversaciones consecutivas, cambios de dirección, preferencias, correcciones humanas, concurrencia y recuperación después de reiniciar el Bridge.
3. Verificar WhatsApp, Instagram y Messenger con identidades y conversaciones de prueba, con envío a clientes reales deshabilitado. Comprobar aislamiento entre dos negocios y permisos de operadores.
4. Con autorización de publicación, aplicar la migración, publicar las funciones Edge compatibles y la web, y distribuir el Bridge mediante el procedimiento oficial de firma. Verificar la versión instalada y los trabajos pendientes antes de activar la memoria por negocio.

No se requiere enviar mensajes a clientes para ejecutar las pruebas locales. Para revertir la exposición, desactivar la memoria del negocio y detener el procesamiento del Bridge actualizado. Una reversión de esquema requiere revisar las dependencias y conservar un respaldo de las notas e historial. No eliminar tablas manualmente en producción.

## Límites

El primer procesamiento toma hasta 24 mensajes recientes por conversación. Los trabajos posteriores procesan hasta 24 mensajes por lote. Un cliente necesita un vínculo CRM confirmado para compartir hechos entre visitas o canales. El sistema conserva un valor por tipo de dato, por lo que las preferencias complejas se resumen en un valor breve. La limpieza automática por antigüedad del historial de cambios requiere una política de retención del negocio.

## Evidencia de la candidata del 1 de enero de 2027

| Verificación | Resultado |
| --- | --- |
| Persistencia, aislamiento, deduplicación y correcciones | 16 pruebas locales de memoria y extracción aprobadas |
| WhatsApp, Instagram y Messenger | Normalizador de Zernio real con eventos sintéticos y memoria local aprobados |
| Panel | Chrome de escritorio claro y móvil oscuro aprobados con RPC simulada |
| Bridge | Bucle real con transporte y proveedor simulados aprobado |
| Migración | Aplicada en PostgreSQL embebido sobre una reproducción local de columnas y restricciones de producción, con funciones auxiliares simuladas |
| Luna real | Intento realizado. El proveedor devolvió un error sin detalle útil. Pendiente repetir con una sesión funcional |
| Canales reales | Pendientes de validación con cuentas de prueba y un entorno actualizado. No se enviaron mensajes a clientes |

El pipeline de GitHub ejecuta lint, build, typecheck del Bridge y las pruebas locales. La validación de la latencia y de los permisos efectivos en un entorno completo sigue pendiente antes de publicar.