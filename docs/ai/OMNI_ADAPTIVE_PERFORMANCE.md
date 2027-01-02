# Rendimiento adaptativo de la bandeja omnicanal

La interpretación inicial usa Luna con esfuerzo bajo. Una interpretación inválida, incompleta o de baja confianza se repite con esfuerzo muy alto. Los turnos complejos conservan ese esfuerzo para generar la respuesta. Las consultas habituales usan esfuerzo medio.

Cuando el conjunto de fuentes es pequeño, el modelo puede clasificarlo y responder en una misma inferencia. Si excluye alguna fuente, se descarta esa respuesta y se genera otra usando solo el conjunto autorizado. Una salida de alcance inválida conserva la recuperación con el clasificador separado. La validación de precios, variantes, disponibilidad y el control de versión del servidor siguen vigentes.

La caché conserva únicamente índices de selección, con una clave derivada del negocio, la consulta, el plan y el contenido de las fuentes. Los cambios de contenido producen una clave nueva. El catálogo y las condiciones comerciales se recuperan nuevamente en cada turno. La caché tiene un límite de 128 entradas y vence a los cinco minutos.

El Bridge limita por separado las inferencias remotas y el análisis multimedia local. Una entrada nueva invalida el turno anterior en el servidor. El worker consulta el estado cada 750 ms y cancela las llamadas pendientes al detectar el cambio. El servidor vuelve a verificar la versión antes de aceptar y enviar. La compactación se ejecuta en segundo plano y cede capacidad ante turnos interactivos.

## Medición

`omni_turn_performance` registra duraciones por etapa, uso de tokens informado por el proveedor y la aceptación del envío por el proveedor. `received_at` corresponde al inicio de la ventana de agrupación de mensajes. `provider_accepted_at` indica la primera aceptación y `last_provider_accepted_at` la última cuando hay adjuntos. Las confirmaciones de entrega del canal pueden llegar después.

La medición de extremo a extremo se obtiene restando `received_at` a `last_provider_accepted_at`. Los tiempos de etapas anidadas se superponen. La tabla tiene acceso restringido a servicio y no guarda texto de mensajes.

La consulta histórica de producción del 01/01/2027 encontró 80 turnos con salida aceptada en los últimos siete días. La mediana hasta la creación de la salida fue 14,50 s, el percentil 95 fue 84,13 s y el máximo 174,18 s. El historial carece de la marca de aceptación, por lo que estos valores no representan el tiempo completo de envío.

## Verificación

Las pruebas de contrato usan datos sintéticos y cubren aislamiento, cancelación, fuentes mayoristas, variantes, fotos, concurrencia y conversaciones extensas. El ensayo con proveedor real se ejecuta desde el directorio del Bridge mediante `node --import tsx test/bench-omni-adaptive-real.mjs --real`. Compara las rutas anterior y adaptativa con datos sintéticos, sin enviar mensajes reales. La medición completa de canal requiere un entorno de prueba con un destinatario autorizado y las marcas del outbox.

Antes de publicar, verificar la calidad con Luna real, comparar los percentiles y validar el envío en un canal de prueba. Aplicar la migración, actualizar la función `omni-worker` y publicar el Bridge firmado mediante el sistema de firma oficial. Revisar el estado de los workers y conservar la versión anterior para reversión.
