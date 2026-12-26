# Bandeja omnicanal con Zernio

La bandeja integra WhatsApp Business, Instagram y Messenger de páginas comerciales. No incluye Marketplace ni perfiles personales. Los operadores revisan y envían manualmente los mensajes. Las sugerencias de IA requieren un Bridge compatible, Conocimientos y habilitación por negocio y conversación.

## Configuración de producción

Configurar en Supabase los secretos `ZERNIO_API_KEY`, `ZERNIO_WEBHOOK_SECRET`, `ZERNIO_APP_URL` (origen HTTPS de RivaStock) y `OMNI_DISPATCH_SECRET` para el despachador programado. Registrar el webhook de Zernio en `/functions/v1/zernio-webhook` con su secreto de firma. Configurar la invocación periódica de `zernio-dispatch` con el secreto correspondiente. Mantener los secretos fuera del repositorio.

Desde Configuración > Canales, probar la conexión y completar OAuth para cada cuenta comercial. Comprobar la recepción de un evento firmado y la entrega de una respuesta de prueba autorizada. Las imágenes recibidas se resuelven mediante un proxy restringido. Los envíos manuales admiten texto dentro de la ventana permitida por el canal.

## Operación

Las entradas se deduplican por identificador. La bandeja conserva la separación por negocio mediante RLS. Las salidas ambiguas requieren conciliación manual antes de reintentar. Las propuestas de CRM requieren confirmación. Para detener la IA, deshabilitar sugerencias por negocio. Para detener el tráfico entrante, desactivar el webhook en Zernio. Conservar tablas y auditoría durante una reversión de la aplicación.
