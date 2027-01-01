import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

const owner = '10000000-0000-4000-8000-000000000001';
const other = '10000000-0000-4000-8000-000000000002';
const conversation = '20000000-0000-4000-8000-000000000001';
let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  // The stub records the query passed to the existing catalog search.
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE omni_messages(id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      owner_uid uuid, conversation_id uuid, direction text, status text, body text, occurred_at timestamptz);
    CREATE TABLE omni_conversations(id uuid PRIMARY KEY,owner_uid uuid,control text,version bigint);
    CREATE TABLE omni_settings(owner_uid uuid PRIMARY KEY,auto_reply_enabled boolean,suggestions_enabled boolean,
      auto_reply_since timestamptz,agent_text_model text,agent_full_stock boolean,agent_share_images boolean);
    CREATE TABLE omni_suggestions(id uuid PRIMARY KEY,owner_uid uuid,conversation_id uuid,status text,
      answer text,created_at timestamptz,available_at timestamptz,version bigint,sources jsonb);
    CREATE TABLE omni_outbox(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_uid uuid,conversation_id uuid,
      request_key uuid,body text,auto_suggestion_id uuid,auto_image_order integer,auto_product_id uuid,
      auto_product_price numeric,available_at timestamptz DEFAULT now(),status text DEFAULT 'pending',
      created_at timestamptz DEFAULT now(),UNIQUE(owner_uid,request_key));
    CREATE TABLE test_products(id uuid PRIMARY KEY,owner_uid uuid,price numeric,photo text);
    CREATE FUNCTION omni_agent_normalize(text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
      SELECT btrim(regexp_replace(translate(lower(coalesce($1,'')),'áéíóúüñ','aeiouun'),'[^[:alnum:]]+',' ','g')) $$;
    CREATE FUNCTION omni_photo_followup_target(uuid,uuid,jsonb) RETURNS uuid LANGUAGE sql AS $$ SELECT null::uuid $$;
    CREATE FUNCTION omni_agent_should_share_images(text) RETURNS boolean LANGUAGE sql AS $$
      SELECT coalesce($1 ILIKE '%mostrame%' OR $1 ILIKE '%foto%',false) $$;
    CREATE FUNCTION omni_agent_photo(uuid,uuid,numeric) RETURNS text LANGUAGE sql AS $$
      SELECT photo FROM test_products WHERE owner_uid=$1 AND id=$2 AND price=$3 $$;
    CREATE FUNCTION omni_agent_price(numeric) RETURNS text LANGUAGE sql AS $$ SELECT $1::text $$;
    CREATE FUNCTION ai_omni_stock_page(uuid,text,uuid) RETURNS jsonb LANGUAGE sql AS $$
      SELECT jsonb_build_object('query',$2) $$;
  `);
  await db.exec(readFileSync(new URL('../../supabase/migrations/20270101183227_omni_conversational_photo_search.sql', import.meta.url), 'utf8'));
}, 60000);

beforeEach(async () => {
  await db.exec('TRUNCATE omni_messages,omni_conversations,omni_settings,omni_suggestions,omni_outbox,test_products RESTART IDENTITY');
});
afterAll(async () => { await db?.close(); });

async function message(direction: string, body: string, minutes: number, uid = owner, status = direction === 'incoming' ? 'received' : 'read') {
  await db.query(`INSERT INTO omni_messages(owner_uid,conversation_id,direction,status,body,occurred_at)
    VALUES($1,$2,$3,$4,$5,now()-make_interval(mins=>$6::int))`, [uid,conversation,direction,status,body,minutes]);
}

async function lookup(question: string, uid = owner) {
  const result = await db.query<{ result: { query: string } }>('SELECT ai_omni_stock_page($1,$2,$3) AS result', [uid,question,conversation]);
  return result.rows[0].result.query;
}

describe('conversational catalog photo search', () => {
  it('turns product interest into a catalog search', async () => {
    expect(await lookup('Hola me interesan los juguetes')).toBe('quiero ver los juguetes');
    expect(await lookup('Me interesa el auricular S20')).toBe('quiero ver el auricular s20');
    expect(await lookup('¿Cuál es el horario?')).toBe('¿Cuál es el horario?');
  });

  it('retrieves the original request after an offered list of photos', async () => {
    await message('incoming','Hola me interesan los juguetes',3);
    await message('outgoing','Si querés, te muestro algunas opciones variadas con fotos y precios vigentes.',2);
    await message('incoming','Dale mostrame',1);
    expect(await lookup('Dale mostrame')).toBe('quiero ver fotos los juguetes');
    expect(await lookup('Dale mostrame',other)).toBe('Dale mostrame');
  });

  it('does not reuse an unrelated, undelivered or stale offer', async () => {
    await message('incoming','Hola me interesan los juguetes',3);
    await message('outgoing','Si querés, te muestro fotos.',2,owner,'failed');
    await message('incoming','Dale mostrame',1);
    expect(await lookup('Dale mostrame')).toBe('Dale mostrame');
    await db.exec('TRUNCATE omni_messages');
    await message('incoming','Hola me interesan los juguetes',1500);
    await message('outgoing','Si querés, te muestro fotos.',1499);
    await message('incoming','Dale mostrame',1);
    expect(await lookup('Dale mostrame')).toBe('Dale mostrame');
  });

  it('does not treat a different latest question as acceptance', async () => {
    await message('incoming','Hola me interesan los juguetes',4);
    await message('outgoing','Si querés, te muestro fotos.',3);
    await message('incoming','Dale mostrame',2);
    await message('incoming','¿Cuánto cuesta el envío?',1);
    expect(await lookup('Dale mostrame')).toBe('Dale mostrame');
  });

  it.each(['Dale', 'Dale mostrame'])('queues verified photos after %s to a delivered offer', async reply => {
    const suggestion = '30000000-0000-4000-8000-000000000001';
    const product = '40000000-0000-4000-8000-000000000001';
    await message('incoming','Hola me interesan los juguetes',3);
    await message('outgoing','Si querés, te muestro opciones con fotos y precios.',2);
    await message('incoming',reply,1);
    await db.query(`INSERT INTO omni_conversations VALUES($1,$2,'suggest',1)`, [conversation,owner]);
    await db.query(`INSERT INTO omni_settings VALUES($1,true,true,now()-interval '1 hour','codex-luna',true,true)`, [owner]);
    await db.query(`INSERT INTO test_products VALUES($1,$2,12000,'https://example.test/toy.jpg')`, [product,owner]);
    await db.query(`INSERT INTO omni_suggestions VALUES($1,$2,$3,'ready','Ahora no tengo fotos ni precios vigentes.',now(),now(),1,$4::jsonb)`,
      [suggestion,owner,conversation,JSON.stringify({products:[{id:product,name:'Juguete',price:12000}]})]);
    await db.query('SELECT * FROM omni_auto_prepare($1)',[owner]);
    const rows = (await db.query<{auto_product_id:string|null;body:string}>('SELECT auto_product_id,body FROM omni_outbox ORDER BY auto_image_order')).rows;
    expect(rows.map(row => row.auto_product_id)).toEqual([null,product]);
    expect(rows[0].body).toBe('Te paso las opciones disponibles con sus precios.');
    await db.query('SELECT * FROM omni_auto_prepare($1)',[owner]);
    expect((await db.query('SELECT id FROM omni_outbox')).rows).toHaveLength(2);
  });

  it('does not authorize photos for an unrelated affirmative', async () => {
    await message('incoming','¿Cuánto cuesta el envío?',3);
    await message('outgoing','El envío depende de la zona.',2);
    await message('incoming','Dale',1);
    const result = await db.query<{ allowed:boolean }>('SELECT omni_conversational_photo_acceptance($1,$2) AS allowed',[owner,conversation]);
    expect(result.rows[0].allowed).toBe(false);
  });
});
