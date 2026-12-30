import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('budget contexts remove unfiltered notices without altering other task state',async()=>{
  const db=new PGlite();
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE FUNCTION omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) RETURNS jsonb
      LANGUAGE sql AS $$ SELECT $4->'fixture' $$;`);
    await db.exec(await readFile(new URL('../supabase/migrations/20261229000600_ai_catalog_budget_notice.sql',import.meta.url),'utf8'));
    const id='10000000-0000-4000-8000-000000000001';
    const fixture={products:[{id,price:12000}],task_state:{search_notice:'Lista sin filtrar',query:'catálogo'}};
    const call=async(question,value=fixture)=>(await db.query('SELECT omni_suggestion_context_v2($1,$1,$1,$2) AS x',
      [id,JSON.stringify({question,fixture:value})])).rows[0].x;
    for(const q of ['Hasta $12000','Presupuesto de 12.000','Máximo 12000','Menos de 12000']) {
      assert.deepEqual(await call(q),{products:fixture.products,task_state:{query:'catálogo'}});
    }
    assert.deepEqual(await call('¿Cuánto sale?'),fixture);
    assert.equal(await call('Hasta $12000',null),null);
    assert.deepEqual(await call('Hasta $12000',{products:[]}),{products:[]});
  } finally {await db.close();}
});
