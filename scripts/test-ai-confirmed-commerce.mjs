import test from 'node:test';
import assert from 'node:assert/strict';
import { createCommercialDatabase } from './fixtures/ai-commercial-db.mjs';

test('commercial proposals require current authority, unchanged prices and one owner confirmation',async()=>{
 const fixture=await createCommercialDatabase();
 const {db,owner,other,customer,product,profile,chat,job,q,scope,preview,propose,confirm}=fixture;
 try {
 await assert.rejects(propose(),/no autorizada/);
 await scope(1,['quote.create','order.create']);
 await db.exec("UPDATE ai_agent_profiles SET status='active'");
 const v=await preview();assert.equal(v.despues.total,50000);assert.equal(v.despues.items[0].productName,'S20 azul');
 await assert.rejects(preview('quote.create',[{product_id:product,quantity:6}]),/Stock insuficiente/);
 await assert.rejects(preview('quote.create',[{product_id:product,quantity:1},{product_id:product,quantity:1}]),/repetido/);
 const first=await propose();assert.equal(await q('SELECT count(*)::int x FROM quotes'),0);
 await db.exec('UPDATE products SET sale_price=26000');
 await assert.rejects(confirm(first.request_id),/datos cambiaron/);
 const second=await propose();const result=await confirm(second.request_id);
 assert.equal(result.ok,true);assert.deepEqual(await confirm(second.request_id),result);
 assert.equal(await q('SELECT count(*)::int x FROM quotes'),1);
 const order=await propose('order.create');
 await db.exec("UPDATE ai_agent_profiles SET status='paused'");
 await assert.rejects(confirm(order.request_id),/agente cambió/);
 await db.exec("UPDATE ai_agent_profiles SET status='active'");
 const placed=await confirm(order.request_id);assert.equal(placed.ok,true);
 assert.equal(await q('SELECT stock x FROM products'),5);assert.equal(await q('SELECT count(*)::int x FROM orders'),1);
 await db.exec(`SET test.uid='${other}'`);await assert.rejects(confirm(second.request_id),/inválida/);
 }finally{await db.close();}
});
