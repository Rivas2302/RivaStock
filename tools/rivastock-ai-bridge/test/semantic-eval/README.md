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

## Validación reproducible en Windows

En una copia aislada de la rama de trabajo, con Node 24, las dependencias instaladas y la sesión autorizada del Bridge disponible, ejecutá desde la raíz del repositorio

```powershell
& .\tools\rivastock-ai-bridge\windows\validate-luna.ps1
```

También podés elegir una carpeta privada fuera del repositorio con `-OutputDirectory`. El script usa la sesión existente. No inicia el trabajador de bandeja, no envía mensajes y no modifica Supabase. Primero ejecuta `price-rosa` y, si el proveedor responde, ejecuta los 24 casos con Luna en esfuerzo muy alto. Un error de calidad del primer caso no impide medir los restantes. Si falta la sesión o falla el proveedor inicial, guarda el bloqueo y termina con código 2.

Cada ejecución crea una carpeta nueva con `preflight.json`, `semantic-24.json` cuando se pudo iniciar la batería y `summary.json`. Por defecto se guarda bajo `%USERPROFILE%\.rivastock-ai-bridge\validation`. El informe conserva respuestas sintéticas para revisar naturalidad, pertinencia y continuidad. Revisá especialmente `photo-context`, `delivery-context`, `more-options` y `ordinal-blue`. La rúbrica automática mide hechos y decisiones, no certifica naturalidad ni aprendizaje persistente.

Se registran tiempos por caso, tiempos de proveedor, p50 y p95 con tamaño de muestra, y tokens informados por el SDK cuando están disponibles. Los tokens de caché y razonamiento se informan por separado. Si el SDK no los entrega, quedan ausentes. El código de salida 0 exige completar los 24 casos, al menos 95 % de aciertos del modelo y ningún fallo crítico. Un resultado positivo requiere revisión humana de los textos y no completa los 100 escenarios integrales.

Para incluir la evaluación real de extracción y recuperación de memoria, ejecutá

```powershell
& .\tools\rivastock-ai-bridge\windows\validate-luna.ps1 -IncludeMemory
```

Esta opción realiza llamadas adicionales a Luna y exige la caché local de embeddings. La comprueba sin permitir descargas antes de comenzar las llamadas de memoria. Guarda el informe bajo `memory` en la carpeta de validación. La evaluación usa un almacén temporal en memoria. La persistencia, los permisos y el aprendizaje con acciones requieren además un entorno aislado compatible con Supabase.

La validación completa exige 23 casos del proveedor y un control determinista de políticas contradictorias, ambos porcentajes de al menos 95 %, cero respuestas vacías y cero fallos críticos. Una respuesta vacía impide aprobar aunque el porcentaje supere el umbral. La revisión humana sigue siendo necesaria.

Para medir la ruta local de precios exactos sin llamar al proveedor, ejecutá `npm run bench:catalog-local` desde el Bridge. La comparación usa inferencia simulada y mide únicamente el procesamiento local.
