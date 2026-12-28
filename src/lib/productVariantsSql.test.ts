import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const owner = '10000000-0000-4000-8000-000000000001';
const other = '10000000-0000-4000-8000-000000000002';
const anchor = '20000000-0000-4000-8000-000000000001';
const target = '20000000-0000-4000-8000-000000000002';
const hidden = '20000000-0000-4000-8000-000000000003';
const foreign = '20000000-0000-4000-8000-000000000004';
const group = '30000000-0000-4000-8000-000000000001';
const fields = (value: string) => ({
  __rivastockVariantGroupId: group, __rivastockVariantName: 'Parlante',
  __rivastockVariantAttribute: 'Color', __rivastockVariantValue: value,
});
let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$
      SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
    CREATE FUNCTION public.get_owner_uid(uuid) RETURNS uuid LANGUAGE sql AS $$
      SELECT coalesce(nullif(current_setting('test.owner', true), '')::uuid, $1) $$;
    CREATE FUNCTION public.has_permission(uuid,text,text) RETURNS boolean LANGUAGE sql AS $$
      SELECT coalesce(current_setting('test.write', true) = 'true', false) $$;
    CREATE FUNCTION public.business_status(uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'active'::text $$;
    CREATE TABLE public.products (
      id uuid PRIMARY KEY, user_id uuid NOT NULL, name text NOT NULL, category_id text,
      category text, sale_price numeric DEFAULT 0, stock integer DEFAULT 0, image_url text,
      images text[], description text, custom_fields jsonb, show_in_catalog boolean DEFAULT true,
      catalog_only boolean DEFAULT false, inventory_owner_id uuid, updated_at timestamptz DEFAULT now(),
      created_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.catalog_config (user_id uuid, slug text, enabled boolean, show_out_of_stock boolean);
    CREATE TABLE public.inventory_owner_memberships (user_id uuid, actor_uid uuid, inventory_owner_id uuid, can_operate boolean);
    CREATE TABLE public.inventory_holdings (user_id uuid, product_id uuid, inventory_owner_id uuid, active boolean);
    GRANT USAGE ON SCHEMA public, auth TO anon, authenticated;
  `);
  await db.exec(readFileSync('supabase/migrations/20261228160000_product_variants.sql', 'utf8'));
}, 30000);

beforeEach(async () => {
  await db.exec(`RESET ROLE; TRUNCATE public.products, public.catalog_config;
    SET test.uid = '${owner}'; SET test.owner = ''; SET test.write = 'true';
    TRUNCATE public.inventory_owner_memberships, public.inventory_holdings;`);
  await db.query('INSERT INTO public.catalog_config VALUES ($1, $2, true, false), ($3, $4, true, true)', [owner, 'tienda', other, 'otra']);
  await db.query(`INSERT INTO public.products(id,user_id,name,stock,custom_fields,show_in_catalog)
    VALUES ($1,$2,'Parlante · Rosa',5,$3,true), ($4,$2,'Parlante azul',3,'{"material":"metal"}',true),
    ($5,$2,'Oculto',4,$8,false), ($6,$7,'Ajeno',9,$3,true)`,
  [anchor, owner, JSON.stringify(fields('Rosa')), target, hidden, foreign, other, JSON.stringify(fields('Verde'))]);
});
afterAll(async () => { await db?.close(); });

describe('variantes en Postgres', () => {
  it('vincula un producto existente sin alterar su stock ni sus campos propios', async () => {
    await db.exec('SET ROLE authenticated');
    const result = await db.query<{ result: { name: string; customFields: Record<string, string> } }>(
      'SELECT public.link_product_variant($1,$2,$3) AS result', [anchor, target, 'Azul'],
    );
    expect(result.rows[0].result.name).toBe('Parlante · Azul');
    expect(result.rows[0].result.customFields).toMatchObject({ ...fields('Azul'), material: 'metal' });
    await db.exec('RESET ROLE');
    expect((await db.query<{ stock: number }>('SELECT stock FROM products WHERE id=$1', [target])).rows[0].stock).toBe(3);
  });

  it('rechaza valores duplicados, productos ajenos y usuarios sin permiso', async () => {
    await db.exec('SET ROLE authenticated');
    await expect(db.query('SELECT public.link_product_variant($1,$2,$3)', [anchor, target, ' rosa '])).rejects.toThrow(/existe/i);
    await expect(db.query('SELECT public.link_product_variant($1,$2,$3)', [anchor, foreign, 'Verde'])).rejects.toThrow(/no encontrado/i);
    await db.exec("SET test.write = 'false'");
    await expect(db.query('SELECT public.link_product_variant($1,$2,$3)', [anchor, target, 'Azul'])).rejects.toThrow(/permiso/i);
  });

  it('publica solo variantes visibles del negocio y oculta campos privados', async () => {
    await db.query('SELECT public.link_product_variant($1,$2,$3)', [anchor, target, 'Azul']);
    await db.exec('SET ROLE anon');
    const result = await db.query<{ variants: Array<{ id: string; variant: unknown; customFields?: unknown }> }>(
      'SELECT public.get_public_catalog_variants($1,$2) AS variants', ['tienda', group],
    );
    expect(result.rows[0].variants.map(row => row.id).sort()).toEqual([anchor, target].sort());
    expect(result.rows[0].variants[0].variant).toMatchObject({ groupId: group, attribute: 'Color' });
    expect(result.rows[0].variants[0].customFields).toBeUndefined();
    const page = await db.query<{ page: { items: Array<{ variant: unknown }> } }>(
      "SELECT public.get_public_catalog_products_page('tienda') AS page",
    );
    expect(page.rows[0].page.items).toHaveLength(2);
    expect(page.rows[0].page.items.every(item => Boolean(item.variant))).toBe(true);
    await expect(db.query('SELECT public.link_product_variant($1,$2,$3)', [anchor, target, 'Verde'])).rejects.toThrow();
  });

  it('protege la identidad del grupo y los valores al escribir directamente', async () => {
    await expect(db.query('UPDATE products SET custom_fields=$1 WHERE id=$2', [
      JSON.stringify({ ...fields('Azul'), __rivastockVariantName: 'Otro' }), target,
    ])).rejects.toThrow(/nombre y el tipo/i);
    await expect(db.query('UPDATE products SET custom_fields=$1 WHERE id=$2', [
      JSON.stringify(fields('rosa')), target,
    ])).rejects.toThrow(/existe/i);
  });

  it('exige acceso al inventario de ambos productos para colaboradores', async () => {
    const inventoryOwner = '40000000-0000-4000-8000-000000000001';
    await db.query('UPDATE products SET inventory_owner_id=$1 WHERE user_id=$2', [inventoryOwner, owner]);
    await db.exec(`SET test.uid = '${other}'; SET test.owner = '${owner}'; SET ROLE authenticated;`);
    await expect(db.query('SELECT public.link_product_variant($1,$2,$3)', [anchor, target, 'Azul'])).rejects.toThrow(/permiso/i);
    await db.exec('RESET ROLE');
    await db.query('INSERT INTO inventory_owner_memberships VALUES ($1,$2,$3,true)', [owner, other, inventoryOwner]);
    await db.exec('SET ROLE authenticated');
    const result = await db.query<{ result: { id: string } }>(
      'SELECT public.link_product_variant($1,$2,$3) AS result', [anchor, target, 'Azul'],
    );
    expect(result.rows[0].result.id).toBe(target);
  });
});
