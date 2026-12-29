# Validación del parche de Astra

## 2026-12-29 · Parche de Astra y controles adicionales

La evidencia original recibida corresponde a la revisión anterior. Se conserva en un entorno privado y no certifica la revisión actual. La revisión automática impidió publicar las respuestas y métricas originales en GitHub. El preflight de esta copia terminó con `bridge_home_missing` y cero respuestas nuevas.

| Control | Resultado local |
| --- | --- |
| `npm run lint` | Aprobado |
| `npm test` con HOME temporal y Supabase ficticio en localhost | 294 archivos Vitest, 1.609 pruebas y 24 pruebas Node aprobadas |
| `npm run test:ai-worker-postgres` | 1 prueba aprobada con PostgreSQL WASM y transporte e inferencia sustituidos |
| `npm run check:no-secrets` | Aprobado |
| `npm run test:generator-regressions` en el Bridge | 228 pruebas aprobadas |
| `npm run typecheck` en el Bridge | Aprobado |
| Suite local del Bridge sin los dos archivos MCP | 466 aprobadas y una omitida antes del último control del evaluador |
| Recopilador `--only C12` | 24 pruebas de componentes aprobadas; ver `aceptacion-evidencia-c12-20261229.json` |
| `npm run bench:catalog-local` en el Bridge | 1.000 consultas exactas, cero llamadas simuladas al proveedor; ver `benchmark-catalogo-local-20261229.json` |

La comparación de tiempos es de ejecución local con un proveedor simulado y varía con la carga. No mide la latencia ni tokens de Luna. El recorrido exacto omite inferencia únicamente cuando no existen fuentes, historial, reglas, preferencias ni estado adicional. Los resultados de componentes no acreditan entrega de imágenes ni aceptación integral.

La validación real exige 23 respuestas del proveedor, un control determinista identificado, al menos 95 % en ambos porcentajes, cero respuestas vacías y cero fallos críticos. El evaluador registra por separado las respuestas vacías y la rúbrica v3. La opción de memoria requiere la caché local y usa almacenamiento temporal. Para certificar persistencia se necesita una instancia aislada y verificar escritura, recuperación, actualización y olvido.

El procedimiento privado sigue en `tools/rivastock-ai-bridge/windows/validate-luna.ps1 -IncludeMemory`. No inicia el trabajador ni envía mensajes. Los 100 escenarios integrales permanecen pendientes hasta ejecutar y revisar los recorridos reales en entornos autorizados.

## CI de la revisión integrada

El [workflow 52601909249](https://github.com/Rivas2302/RivaStock/actions/runs/52601909249) aprobó los seis trabajos de aplicación, Bridge y navegador en Windows y Linux para `fde4f22`. Los navegadores y las pruebas de servicios usan datos de prueba. Esta CI no ejecutó Luna real ni Supabase remoto y no acredita los 100 escenarios integrales.
