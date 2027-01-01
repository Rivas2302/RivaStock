# Borrador de PR para AI Workspace productivo

Rama de origen `feat/ia-workspace-productivo`. Destino propuesto `main`. Este borrador es local y no se abrió ni publicó un PR.

Estado de la revisión P6 del 1 de enero de 2027. La candidata permanece sin certificar. La matriz y los bloqueos están registrados en `AVANCE_AI_WORKSPACE_PRODUCTIVO.md`. El flujo `ai-workspace-release-checks.yml` prepara controles dirigidos sin pasos de despliegue y aún no tiene resultados para el SHA candidato.

## Cambios

La entrega reúne chats persistentes, organización y paginación, selección de agentes y correcciones revisables. Incluye sesiones restringidas por política, recuperación de contexto, compactación y diagnósticos seguros. Los chats usan herramientas comerciales autorizadas y mantienen aislado el acceso al sistema operativo.

## Checklist único de publicación

- [ ] Ejecutar los casos reales A–H de `AVANCE_AI_WORKSPACE_PRODUCTIVO.md` en un entorno aislado sin destinatarios reales.
- [ ] Confirmar CI en la base exacta, runtime Edge, pruebas de enlaces en Windows y ausencia de trabajos incompatibles. El chequeo Deno por sí solo no acredita el runtime.
- [ ] Generar y verificar el Bridge 2.4.34 con la firma oficial existente. Contrastar el paquete con el commit limpio y una clave pública independiente. Confirmar compatibilidad del dispositivo vinculado.
- [ ] Revisar las seis migraciones aditivas y preparar el orden coordinado de migraciones, Edge, Bridge y web. No ampliar la audiencia de respuestas automáticas.
- [ ] Obtener autorización específica de Kevin para esta entrega antes de publicar.
- [ ] Tras la autorización, comprobar SHA web, versión y firma del Bridge. Ejecutar un smoke aislado sin enviar mensajes a terceros.

## Reversión

Antes de publicar, registrar los SHA y versiones efectivos de web, Edge y Bridge. Ante un incidente, detener la entrada de trabajos nuevos y dejar terminar o cancelar de forma controlada los incompatibles. Revertir web y Edge a las versiones registradas y usar el paquete previo firmado del Bridge mediante su mecanismo de actualización. Mantener las tablas aditivas y sus datos para preservar el historial. Cualquier limpieza de base requiere una revisión separada y autorización explícita. No restaurar datos productivos para revertir estos cambios.
