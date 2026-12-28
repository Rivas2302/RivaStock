# IA de la bandeja omnicanal

En Bandeja omnicanal > Configurar canales > Entrenar la IA de la bandeja se editan el saludo, la respuesta cuando falta información y las preguntas frecuentes. La prueba de respuesta usa la configuración guardada y no envía mensajes.

## Stock y fotos

Activá Consultar todo el stock disponible para incluir productos del negocio aunque no estén publicados en el catálogo. Enviar fotos de productos adjunta imágenes públicas con nombre y precio. Configurá Productos por tanda entre 1 y 12 (8 por defecto). Si quedan opciones, el cliente puede escribir «más» para continuar la búsqueda sin repetir productos durante la conversación reciente. Solo se ofrecen productos con stock y se vuelve a comprobar su disponibilidad al enviar.

## Atención automática

En Configurar canales, activá Enviar respuestas automáticamente y el alcance global para atender conversaciones nuevas y existentes. Tomar control en una conversación detiene la automatización de ese chat hasta volver a habilitarla. Las reglas y ventanas del canal siguen aplicando.

## Multimedia

Activá Interpretar audios, fotos y videos. Requiere un AI Bridge actualizado y conectado. El Bridge descarga modelos locales al iniciar el procesamiento por primera vez, lo que puede demorar y consumir espacio y memoria. Si los modelos o el decodificador no están disponibles, el Bridge no anuncia soporte multimedia. Las imágenes se describen de forma aproximada. Los videos se analizan mediante hasta tres fotogramas y los primeros 30 segundos de audio. Los adjuntos admitidos tienen un máximo de 16 MB. Para mejorar la precisión del precio o modelo, verificá el catálogo y agregá ejemplos a las preguntas frecuentes.

## Rendimiento

El Bridge procesa hasta tres turnos de conversaciones distintas y limita la generación de texto a uno o dos trabajos simultáneos según la CPU. Las respuestas directas de stock y preguntas frecuentes guardadas pueden evitar la generación local. El procesamiento multimedia se serializa para limitar el consumo de memoria. La cola mantiene la versión de conversación y respeta el control humano.
