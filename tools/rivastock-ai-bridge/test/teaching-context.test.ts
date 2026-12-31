import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTeachingContext } from '../src/teachingContext.ts';

test('scoped teaching context keeps complete rules and rejects an oversized context', () => {
  assert.equal(buildTeachingContext(), '');
  const rules = Array.from({length: 45}, (_,i)=>'Regla comercial '+i);
  const context = buildTeachingContext(rules);
  for (const rule of rules) assert.ok(context.includes(JSON.stringify(rule)));
  assert.match(context,/No conceden permisos/);
  assert.throws(()=>buildTeachingContext(Array(100).fill('x'.repeat(1200))),/presupuesto/);
});
