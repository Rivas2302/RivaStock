# Memoria de conversaciones de la bandeja

La bandeja conserva hasta 24 mensajes recientes para responder referencias y continuaciones. Cuando la respuesta automática está habilitada, genera un resumen acumulativo a partir de esos mensajes y lo actualiza cada 12 mensajes nuevos.

El resumen puede recordar la intención, preferencias, productos ya ofrecidos y asuntos pendientes. La respuesta sigue consultando de nuevo los productos y conocimientos actuales, por lo que el resumen no se usa como fuente de precios, promociones ni disponibilidad.

La memoria se guarda por negocio y conversación. La tabla no permite lectura directa desde cuentas de usuario y la función verifica el Bridge vinculado, la titularidad, el control de la conversación y su versión. Se eliminan los resúmenes al eliminar la conversación. El resumen omite información de contacto, direcciones, precios y cantidades de stock.

Si el envío automático todavía no terminó cuando se genera el resumen, el Bridge reintenta guardarlo. Un fallo de resumen no bloquea la respuesta al cliente y se vuelve a intentar en el siguiente turno.
