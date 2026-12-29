# Evaluación semántica de atención

Los casos usan un catálogo, políticas e historiales sintéticos. El evaluador ejecuta el mismo filtro de respuesta del Bridge y compara hechos y decisiones mediante expresiones normalizadas. No ejecuta herramientas ni conecta canales. Un resultado positivo es una comprobación heurística y requiere revisión humana de las respuestas para medir calidad. No acredita aceptación integral.

Para listar casos sin llamar al modelo desde la carpeta del Bridge

```sh
npm --silent run eval:semantic
```

Para ejecutar una muestra real acotada con una sesión Codex existente

```sh
npm --silent run eval:semantic -- --real --limit 3
```

Se puede elegir `--case ID`, limitar la muestra con `--limit` y repetirla con `--repeat` entre 1 y 3. El modelo solicitado es Luna con esfuerzo `xhigh`. `AI_BRIDGE_CODEX_HOME` y `CODEX_CLI_PATH` permiten usar las rutas autorizadas de la instalación. El proceso termina ante un error del proveedor y devuelve código distinto de cero si alguna respuesta falla. Guardá la salida JSON en una ubicación local apropiada. No contiene datos de clientes, aunque incluye la respuesta generada.

Los casos no cubren instalación, permisos de base de datos, ejecución de herramientas, medios ni envíos. Para esos recorridos sigue siendo necesaria la matriz integral del plan.

El informe separa respuestas del modelo y respuestas de controles deterministas. Estas últimas no suman al porcentaje del modelo. Si ningún caso llegó al proveedor, la ejecución no acredita calidad del modelo y termina con error.
