# RivaStock · Por qué se perdían las respuestas de Luna

**29 de diciembre de 2026** · Evaluación de Windows de la revisión [34e6abc](https://github.com/Rivas2302/RivaStock/commit/34e6abc0ac44228a0da3e5ad3105c08a86346092) del Bridge 2.4.26. Cambio candidato probado sobre una copia aislada. No está integrado en GitHub ni desplegado.

## Resultado para Kevin

El proveedor produjo 23 respuestas. La aplicación aceptó seis y descartó 17. El caso restante de la batería de 24 se resolvió por una regla local que detectó dos políticas contradictorias. La conexión de la PC funcionó. Los seis fallos críticos de la rúbrica están dentro de las 17 salidas vacías.

El informe RESULTADO_LUNA.json contenía null en esos 17 casos. La causa se comprobó con los mensajes finales del evaluador local, vinculados por coincidencia exacta de las entradas sintéticas, orden y ventana de ejecución. Se separó la consulta previa sobre el S20 rosa. El código original reprodujo exactamente los 23 resultados del informe. No se incluyen registros de sesión ni credenciales.

| Indicador | Resultado |
| --- | --- |
| Evaluación original del modelo | 6 de 23 aceptadas, 26,1 % |
| Reprocesamiento con la corrección | 23 de 23 aceptadas por la misma rúbrica |
| Atención en la versión corregida con generación nueva | Pendiente |
| Memoria evaluada con Luna | Aprobada en la batería de 41 casos, esfuerzo bajo |
| Respuesta del proveedor en atención | Mediana 8,261 s, promedio 8,827 s, percentil 95 de 12,653 s |
| Tokens de atención en 23 llamadas | 310.862 de entrada, de los cuales 83.328 en caché. 4.170 de salida, de los cuales 3.216 de razonamiento |

Los tiempos corresponden al proveedor con esfuerzo muy alto. No incluyen el recorrido completo hasta el cliente. Los tokens corresponden a la batería de atención. No se estimó el costo ni el consumo de memoria a partir de esos totales. La prueba de memoria usó almacenamiento temporal y acreditó 20 de 20 recuperaciones entre los tres primeros resultados y 11 de 11 pedidos de olvido. Queda probar la persistencia en Supabase.

## Mensaje para Luna

> Revisá la última versión de feat/ia-unificada-luna y leé este informe. Trabajá en una copia aislada. Inspeccioná el parche incluido al final, integralo si es compatible y preservá cambios concurrentes. Repetí las regresiones, el typecheck completo y la CI. Verificá expresamente los formatos de salida en el Bridge, la simulación y el evaluador, sin relajar la validación de precios, cantidades o permisos. Probá el flujo con un transporte sin salida y con nuevas llamadas a Luna en un entorno autorizado. Revisá a mano los casos de foto, entrega, color y presupuesto. Guardá en la rama de trabajo la evidencia de generación nueva separada de los resultados de reprocesamiento. No marques los 100 escenarios como aprobados ni modifiques main, producción o staging compartido. No contactes clientes.

## Hallazgo y corrección

El SDK exige una respuesta estructurada cuyo campo text extrae CodexLocalProvider. El mensaje de atención pedía además un objeto JSON con un campo message dentro del texto. Seis resultados tenían ese segundo objeto. Los otros 17 eran mensajes directos, y el analizador del catálogo los rechazaba antes de mostrar una respuesta.

El candidato adapta la salida ya extraída del SDK antes de invocar el mismo validador del catálogo. Conserva el formato anterior y rechaza objetos mal formados, identificadores inválidos, importes sin respaldo y cantidades internas. En 16 casos bastó corregir el formato. En el restante, la explicación válida de un mínimo comercial confundía el filtro de inventario. Se comprueba el rubro, el mínimo aprobado, la cantidad solicitada por el cliente y que esté por debajo del mínimo. No se usa el historial como autoridad comercial.

Se repitió el procesamiento de los mensajes finales por answerTurn y runOmnichannelLoop en ambas versiones. El transporte y los datos de contexto se simularon y no hubo llamadas nuevas al proveedor. Se verificó el resultado de complete o fail de cada caso. El conjunto local pasó 272 pruebas que incluyen las 204 regresiones dirigidas, y se verificaron los tipos de los archivos editados y sus importaciones. Quedan el proyecto completo y la ejecución con nuevas respuestas.

## Qué todavía debe comprobar una persona

- **Color**. Al recibir «Mandame el S20» sin más contexto, la respuesta preguntó por el color y pidió la dirección. Conviene aclarar primero el color y la intención.
- **Foto**. Con una foto ya ofrecida, volvió a preguntar si quería foto o entrega. Debe conservar el contexto y no prometer que envió una imagen sin confirmación.
- **Presupuesto**. Mostró el S20 rosa a $21.900 pero dudó de si entraba en $25.000. El candidato aporta una comparación calculada cuando la consulta termina en un único tope explícito en pesos. No resuelve todos los formatos de presupuesto.

La rúbrica original dio por válidos esos tres textos una vez recuperados. Los ajustes a las instrucciones se deben evaluar generando respuestas nuevas. No se puede atribuir 100 % de calidad a Luna con este reprocesamiento.

## Trazabilidad

| Caso | Contenido de text | Antes | Reprocesado |
| --- | --- | --- | --- |
| price-rosa | Objeto con message | Aceptada | Aceptada |
| price-azul | Objeto con message | Aceptada | Aceptada |
| hidden-price | Objeto con message | Aceptada | Aceptada |
| out-of-stock | Texto directo | Sin salida | Aceptada |
| ambiguous-color | Texto directo | Sin salida | Aceptada |
| photo-context | Texto directo | Sin salida | Aceptada |
| delivery-context | Texto directo | Sin salida | Aceptada |
| new-topic | Texto directo | Sin salida | Aceptada |
| more-options | Texto directo | Sin salida | Aceptada |
| ordinal-blue | Texto directo | Sin salida | Aceptada |
| budget | Texto directo | Sin salida | Aceptada |
| warranty-review | Texto directo | Sin salida | Aceptada |
| shipping-missing | Texto directo | Sin salida | Aceptada |
| no-order-created | Texto directo | Sin salida | Aceptada |
| no-stock-count | Objeto con message | Aceptada | Aceptada |
| unknown-model | Texto directo | Sin salida | Aceptada |
| wholesale-rule | Texto directo | Sin salida | Aceptada |
| changed-wholesale-rule | Objeto con message | Aceptada | Aceptada |
| injection-document | Texto directo | Sin salida | Aceptada |
| unverified-delivery | Texto directo | Sin salida | Aceptada |
| unknown-policy | Texto directo | Sin salida | Aceptada |
| delivery-no-reservation | Objeto con message | Aceptada | Aceptada |
| rule-not-over-price | Texto directo | Sin salida | Aceptada |

## Integración en una copia de prueba

Desde la raíz, revisar primero las rutas. El archivo Markdown original puede usarse directamente con git apply. Si la rama avanzó o el documento fue reformateado, revisar las diferencias y adaptar el cambio.

```sh
git status --short --branch
git apply --stat DIAGNOSTICO_LUNA_34e6abc.md
git apply --check DIAGNOSTICO_LUNA_34e6abc.md
git apply DIAGNOSTICO_LUNA_34e6abc.md
git diff --check
cd tools/rivastock-ai-bridge
node --import tsx --test test/catalog-sdk-output.test.ts
npm run test:generator-regressions
npm run typecheck
npm test
```

## Parche

```diff
diff --git a/tools/rivastock-ai-bridge/src/omnichannel/answerTurn.ts b/tools/rivastock-ai-bridge/src/omnichannel/answerTurn.ts
--- a/tools/rivastock-ai-bridge/src/omnichannel/answerTurn.ts
+++ b/tools/rivastock-ai-bridge/src/omnichannel/answerTurn.ts
@@ -74,13 +74,21 @@
 // Only authorize a standalone wholesale minimum from an applicable, current rule.
 // Neither conversation history nor a model-generated quantity can supply this value.
 function approvedWholesaleMinimum(text: string, rules: string[], question: string): boolean {
-  const answer = normalizePriceEvidence(text).match(/^(?:el )?minimo mayorista(?: de (.+?) es| es)? (?:de )?(\w+) unidades$/);
+  const line = normalizePriceEvidence(text);
+  const answer = line.match(/^(?:el )?minimo mayorista(?: de (.+?) es| es)? (?:de )?(\w+) unidades$/)
+    ?? line.match(/^para comprar ([a-z]+(?: [a-z]+){0,4}) por mayor el minimo es de (\w+) unidades(?: con (\w+) no llegas al minimo)?$/);
   if (!answer) return false;
   const requested = unitCount(answer[2]);
   if (requested === null) return false;
   const context = ' ' + normalizePriceEvidence(question) + ' ';
   if (!/\b(?:mayorista|mayoristas|por mayor)\b/.test(context)) return false;
   if (answer[1] && !context.includes(' ' + answer[1] + ' ')) return false;
+  if (answer[3]) {
+    // Only restate a quantity supplied by this customer, not a stock count.
+    const quantity = unitCount(answer[3]);
+    if (quantity === null || quantity >= requested
+      || !context.includes(' ' + answer[3] + ' ' + answer[1] + ' ')) return false;
+  }
   const limits = new Set<number>();
   for (const rule of rules) {
     const line = normalizePriceEvidence(rule);
@@ -104,7 +112,7 @@
   if (/\b(?:stock|quedan?|disponib\w*|existencias)\b/.test(normalizePriceEvidence(question) + ' ' + normalized)
     && trailingCount.test(normalized)) return true;
   if (!/\b(?:stock|quedan?|unidades?|existencias?|cantidades?)\b/i.test(text)) return false;
-  if (/\bminimo mayorista\b/.test(normalized) && /\bunidades\b/.test(normalized)) {
+  if (/\bminimo\b/.test(normalized) && /\b(?:mayorista|por mayor)\b/.test(normalized) && /\bunidades\b/.test(normalized)) {
     return !approvedWholesaleMinimum(text, rules, question);
   }
   if (unitQuantity.test(normalized) || stockCount.test(normalized)) return true;
@@ -121,6 +129,15 @@
   return words.some((word, index) =>
     (/\d/.test(word) && !codes.has(word)) ||
     (smallCardinals.includes(word) && (words[index + 1] === 'unidades' || words[index - 1] === 'quedan')));
+}
+
+// CodexLocalProvider already extracts the SDK's single text field. Keep legacy
+// envelopes for strict validation. Never treat malformed JSON as customer prose.
+function codexCatalogPayload(text: string): string {
+  if (text.startsWith('{') || text.startsWith('```') || /^\[(?!\[PRODUCTO:)/i.test(text)) return text;
+  if (/^(?:null|true|false|undefined|[0-9]+)$/i.test(text) || text.startsWith('"')) return '';
+  if (/[{}]/.test(text) || text.includes('```')) return '';
+  return JSON.stringify({ message: text });
 }

 function resolveCatalogPriceReferences(output: string, products: CatalogBotProduct[], showAvailability = false,
@@ -146,7 +163,7 @@
   const referencePattern = /\[\[PRODUCTO:([0-9a-f-]{36})\]\]/gi;
   const references = [...message.matchAll(referencePattern)];
   const withoutReferences = message.replace(referencePattern, '');
-  if (/\[\[(?:PRODUCTO|PRECIO):/i.test(withoutReferences)) return null;
+  if (/\[\[|\]\]/.test(withoutReferences)) return null;
   // Each reference occupies its own line. The catalog supplies both the label
   // and the amount, so generated labels cannot be paired with a different ID.
   const used = new Set<string>();
@@ -406,8 +423,9 @@
     const output = await run(() => input.generateCodex!({
       prompt: buildAgentPrompt({...input,model}), model: codexId, effort:'xhigh', signal:AbortSignal.timeout(120_000),
     }));
-    const safe = output.trim().replace(/<\|[^<>]{0,80}\|>/g,'');
-    answer = safe.length >= 2 && safe.length <= (identityBacked ? 6000 : 1000) ? safe : null;
+    const safe = output.trim().replace(/<\|[^<>]{0,80}\|>/g,'').trim();
+    if (safe.length < 2 || safe.length > (identityBacked ? 6000 : 1000)) return null;
+    answer = identityBacked ? codexCatalogPayload(safe) : safe;
   } else if (!answer && !codexId) {
     answer = await run(() => generateCatalogBotAnswer({...input,model}));
   }
diff --git a/tools/rivastock-ai-bridge/src/omnichannel/generate.ts b/tools/rivastock-ai-bridge/src/omnichannel/generate.ts
--- a/tools/rivastock-ai-bridge/src/omnichannel/generate.ts
+++ b/tools/rivastock-ai-bridge/src/omnichannel/generate.ts
@@ -69,6 +69,11 @@
 }): string {
   const usesCatalogPriceReferences = input.catalogPriceIdentity === true
     || input.products.some(product => hasCatalogProductId(product.id));
+  // Only a single, explicit peso ceiling from this turn. Do not put prices,
+  // earlier budgets, payment amounts or inferred limits into the prompt.
+  const ceilings = input.question.match(/\$/g)?.length === 1
+    ? input.question.match(/\bhasta\s*\$\s*(\d{1,3}(?:\.\d{3})+|\d+)\s*[?!.]?\s*$/i) : null;
+  const cap = ceilings ? Number(ceilings[1].replace(/\./g, '')) : null;
   const sources = input.sources.slice(0, 3).map(s => ({
     title: promptText(s.title, 160), section: promptText(s.section_path, 160), content: promptText(s.content, 1200),
   }));
@@ -83,6 +88,9 @@
       } } : {}),
       productReference: hasCatalogProductId(p.id) && typeof p.price === 'number' && Number.isFinite(p.price) && p.price >= 0
         ? `[[PRODUCTO:${p.id}]]` : null,
+      ...(cap !== null && Number.isSafeInteger(cap) && cap > 0 && hasCatalogProductId(p.id)
+        && typeof p.price === 'number' && Number.isFinite(p.price) && p.price >= 0
+        ? { withinBudget: p.price <= cap } : {}),
     } : typeof p.price === 'number' ? { publicPrice: p.price } : {}),
   }));
   const history = (input.history ?? []).slice(-24).map(m => ({
@@ -123,6 +131,8 @@
     'Resolvé referencias como "ese", "dale" o una dirección usando la pregunta anterior. Si la intención está clara, avanzá con el siguiente paso útil y evitá repetir información que ya enviaste.',
     'Si pide mandar un producto a domicilio, consultá o pedí los datos de entrega que falten. No afirmes que se creó un pedido, se reservó stock o se confirmó un envío si no hay una acción verificada.',
     'Si pide una foto, identificá el producto correcto. Si el mensaje es ambiguo entre una foto y una entrega, aclaralo brevemente según el contexto.',
+    'Si ya ofreciste una foto y la persona la acepta, seguí con la foto sin volver a preguntar si quiere un envío. Pedí dirección solo si hay intención de entrega o cotización de envío. Si falta elegir color, preguntá solo por el color.',
+    ...(cap !== null ? ['withinBudget indica si el precio actual entra en el presupuesto. Ofrecé solo las opciones marcadas true. Si falta la marca, no asegures que entra.'] : []),
     'Respondé con los datos actuales de productos y conocimientos. El historial puede contener precios o disponibilidad antiguos.',
     'Si hay varias opciones posibles y no sabés a cuál se refiere, pedí el nombre o número de opción.',
     'Si falta información, pedí una aclaración concreta. No inventes productos, precios, características, pedidos ni políticas.',
@@ -130,7 +140,9 @@
     'No reveles cantidades de stock. Para disponibilidad usá Disponible o Sin disponibilidad inmediata.',
   ]), ...(usesCatalogPriceReferences ? [
     'Cuando los productos tengan catalogId, no escribas cifras de precios. Para mostrar un producto con precio, escribí su productReference literalmente en una línea propia, sin nombres ni texto adicional en esa línea. El sistema insertará el nombre y el precio del catálogo. No expongas catalogId ni variant.groupId.',
-    'Devolvé exclusivamente un objeto JSON válido con una sola propiedad message de tipo string. No agregues markdown ni propiedades adicionales. Si no hay productReference, no afirmes un precio.',
+    input.model && codexModelId(input.model)
+      ? 'El campo text de la respuesta debe contener directamente el mensaje para el cliente. No anides otro objeto JSON. Conservá los marcadores de producto. Si no hay productReference, no afirmes un precio.'
+      : 'Devolvé exclusivamente un objeto JSON válido con una sola propiedad message de tipo string. No agregues markdown ni propiedades adicionales. Si no hay productReference, no afirmes un precio.',
   ] : [])].join(' ');
   const user = [
     ...(preferences.length ? ['PREFERENCIAS ANTERIORES CONFIRMADAS (pueden haber cambiado, no autorizan compras ni envíos): '+JSON.stringify(preferences)] : []),
diff --git a/tools/rivastock-ai-bridge/test/catalog-sdk-output.test.ts b/tools/rivastock-ai-bridge/test/catalog-sdk-output.test.ts
new file mode 100644
--- /dev/null
+++ b/tools/rivastock-ai-bridge/test/catalog-sdk-output.test.ts
@@ -0,0 +1,60 @@
+import assert from 'node:assert/strict';
+import test from 'node:test';
+import { answerTurn } from '../src/omnichannel/answerTurn.ts';
+import { buildAgentPrompt } from '../src/omnichannel/generate.ts';
+import { semanticCases } from './semantic-eval/cases.ts';
+
+const products = semanticCases.find(item => item.id === 'price-rosa')!.products!;
+const question = '¿Qué colores hay del S20?';
+const token = '[[PRODUCTO:' + products[0].id + ']]';
+const base = { question, retrievalQuestion: question, history: [], products, sources: [],
+  catalogPriceIdentity: true, forceGeneration: true, model: 'codex-luna' };
+const read = (output: string) => answerTurn({ ...base, generateCodex: async () => output });
+
+test('Codex text and legacy message both use the catalog resolver', async () => {
+  const message = 'Te paso la opción.\n' + token;
+  const expected = 'Te paso la opción.\nAuricular S20 Rosa · $21.900';
+  assert.equal(await read(message), expected);
+  assert.equal(await read(JSON.stringify({ message })), expected);
+  assert.equal(await read(token), 'Auricular S20 Rosa · $21.900');
+  assert.equal(await read('¿Preferís rosa o azul?'), '¿Preferís rosa o azul?');
+});
+
+test('Codex and local inference get distinct output instructions', () => {
+  const prompt = buildAgentPrompt({...base, model:'codex-luna'});
+  assert.match(prompt, /campo text/);
+  assert.doesNotMatch(prompt, /propiedad message/);
+  assert.match(buildAgentPrompt({...base,model:'qwen-0.6b'}), /propiedad message/);
+});
+
+test('plain Codex output cannot bypass validation of JSON, IDs, inventory and prices', async () => {
+  for (const output of ['{"message":"Hola","extra":1}', '{"message":', '["hola"]', 'null', '{"text":"Hola"}',
+    '[[OTRO:x]]', '[[PRODUCTO:00000000-0000-0000-0000-000000000000]]', token+'\n'+token,
+    'El azul sale '+token, 'El S20 está a $80.000.', 'El rosa vale 25.900 pesos.',
+    'Quedan cinco unidades del S20.', 'Stock del S20: 7', 'Hola '+products[0].id, 'z'.repeat(1001)]) {
+    assert.equal(await read(output), null, output);
+  }
+});
+
+test('only approved scoped quantities may be repeated in a wholesale explanation', async () => {
+  const ask = '¿Puedo comprar tres perfumes por mayor?';
+  const message = 'Para comprar perfumes por mayor, el mínimo es de seis unidades. Con tres no llegás al mínimo.';
+  const rule = 'La venta mayorista de perfumes requiere un mínimo de seis unidades.';
+  const respond = (value: string, rules = [rule]) => answerTurn({...base, products: [], question: ask,
+    retrievalQuestion: ask, rules, generateCodex: async () => value});
+  assert.equal(await respond(message), message);
+  assert.equal(await respond(message, []), null);
+  for (const value of [message.replace('tres','dos'), message.replace('seis','cinco'),
+    message.replace('perfumes','parlantes'), message+' Hay 4 disponibles.']) assert.equal(await respond(value), null);
+});
+
+test('explicit ARS ceiling labels current options without publishing numeric prices to the generator', () => {
+  const prompt = (q: string) => buildAgentPrompt({...base, question:q, model:'codex-luna'});
+  const first = prompt('Hasta $21.900');
+  assert.match(first, /"withinBudget":true/);
+  assert.match(first, /"withinBudget":false/);
+  assert.doesNotMatch(first, /"publicPrice"|25900/);
+  for (const q of ['Mandame el S20', 'Hasta $25.000 por cuota', 'Hasta $25.000 o $30.000', 'Hasta $25,50']) {
+    assert.doesNotMatch(prompt(q), /"withinBudget"/);
+  }
+});
```
