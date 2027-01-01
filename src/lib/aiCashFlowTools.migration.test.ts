import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';

const owner = '10000000-0000-4000-8000-000000000001';
const other = '10000000-0000-4000-8000-000000000002';
let db: PGlite;
const period = { desde: '2026-11-01', hasta: '2026-11-30' };

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE TABLE public.ai_agent_capabilities(name text PRIMARY KEY,description text NOT NULL,module text,risk text NOT NULL);
    INSERT INTO public.ai_agent_capabilities
      SELECT 'existing_' || n, 'Existing ' || n, NULL, 'read' FROM generate_series(1,20) n;
    CREATE TABLE public.ai_agent_profiles(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_uid uuid NOT NULL,name text NOT NULL,goal text NOT NULL,
      destination text NOT NULL,tools text[] NOT NULL DEFAULT '{}',model text NOT NULL,effort text NOT NULL,
      status text NOT NULL DEFAULT 'draft',revision integer NOT NULL DEFAULT 1,updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE FUNCTION public.omni_owner_for(text) RETURNS uuid LANGUAGE sql STABLE
      AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
    CREATE FUNCTION public.ai_chat_agent_manage(p_chat uuid,p_profile uuid DEFAULT NULL,p_change boolean DEFAULT false)
      RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
    CREATE FUNCTION public.business_require_active(uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;
    CREATE FUNCTION public.business_module_enabled(uuid,text) RETURNS boolean LANGUAGE sql STABLE
      AS $$ SELECT $1 = '${owner}'::uuid $$;
    CREATE TABLE public.cash_flow(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,date date NOT NULL,type text NOT NULL,
      source text NOT NULL,description text,category text,amount numeric NOT NULL,payment_method text,status text,
      sale_id uuid,notes text,created_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.cash_closings(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,date date NOT NULL,
      expected_cash numeric,counted_cash numeric,difference numeric,notes text,created_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.quotes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,number text,client_name text,
      status text,total numeric,created_at timestamptz,expires_at timestamptz);
    CREATE TABLE public.suppliers(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,name text,contact_name text,
      phone text,email text,category text,payment_terms text,is_active boolean,created_at timestamptz);
    CREATE TABLE public.supplier_orders(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,supplier_name text,
      ordered_on date,reference text,status text,tracking_number text,notes text);
    CREATE TABLE public.stock_intakes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,date date,product_name text,
      quantity integer,purchase_price numeric,supplier text);
    CREATE TABLE public.customers(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,name text);
    CREATE TABLE public.customer_transactions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,customer_id uuid,
      date date,type text,amount numeric,payment_method text,description text,related_sale_id uuid);
    INSERT INTO public.quotes(user_id,number,client_name,status,total,created_at,expires_at) VALUES
      ('${owner}','P-1','Cliente','sent',120,'2026-11-03 15:00Z','2026-11-20 15:00Z'),
      ('${other}','P-2','Ajeno','sent',999,'2026-11-03 15:00Z','2026-11-20 15:00Z');
    INSERT INTO public.suppliers(user_id,name,contact_name,phone,email,category,payment_terms,is_active,created_at)
      VALUES ('${owner}','Proveedor','Contacto','123',NULL,'Tecnología','Contado',true,now());
    INSERT INTO public.supplier_orders(user_id,supplier_name,ordered_on,reference,status)
      VALUES ('${owner}','Proveedor','2026-11-05','Ref','pending');
    INSERT INTO public.stock_intakes(user_id,date,product_name,quantity,purchase_price,supplier)
      VALUES ('${owner}','2026-11-06','Producto',2,40,'Proveedor');
    INSERT INTO public.customers(id,user_id,name) VALUES ('90000000-0000-4000-8000-000000000001','${owner}','Cliente');
    INSERT INTO public.customer_transactions(user_id,customer_id,date,type,amount,description)
      VALUES ('${owner}','90000000-0000-4000-8000-000000000001','2026-11-07','payment',35,'Pago');
    INSERT INTO public.cash_flow(user_id,date,type,source,description,category,amount,payment_method,status) VALUES
      ('${owner}','2026-11-02','Ingreso','Venta','Venta','Ventas',500,'Efectivo','Pagado'),
      ('${owner}','2026-11-03','Gasto','Gasto','Nafta','Transporte',100,'Efectivo','Pagado'),
      ('${owner}','2026-11-04','Gasto','Gasto','Envío','Transporte',50,'Transferencia','Pagado'),
      ('${owner}','2026-11-05','Gasto','Gasto','Alquiler','Local',900,'Transferencia','Pendiente'),
      ('${owner}','2026-11-06','Ingreso','Manual','Por cobrar','Otros',70,'Efectivo','Pendiente'),
      ('${owner}','2026-12-01','Gasto','Gasto','Fuera de período','Otros',800,'Efectivo','Pagado'),
      ('${other}','2026-11-03','Gasto','Gasto','Ajeno','Privado',999,'Efectivo','Pagado');
    INSERT INTO public.cash_closings(user_id,date,expected_cash,counted_cash,difference,notes) VALUES
      ('${owner}','2026-11-04',400,390,-10,'Faltante'),
      ('${other}','2026-11-04',999,999,0,'Ajeno');
  `);
  await db.exec(readFileSync('supabase/migrations/20270101190000_ai_cashflow_read_tools.sql','utf8'));
  await db.exec(readFileSync('supabase/migrations/20270101190100_ai_business_read_tools.sql','utf8'));
}, 30_000);

afterAll(async () => { await db?.close(); });

async function read(name:string, args:Record<string,unknown> = period, uid = owner) {
  const {rows} = await db.query<{data:Record<string,unknown>}>('SELECT public.ai_tool_'+name+'($1,$2::jsonb) AS data',[uid,JSON.stringify(args)]);
  return rows[0].data;
}

it('summarizes paid cash separately from pending and filters by owner and date', async () => {
  expect(await read('caja_resumen')).toMatchObject({
    ingresos_pagados:500,gastos_pagados:150,diferencia_periodo:350,ingresos_pendientes:70,gastos_pendientes:900,
    cantidad_movimientos:5,gastos_por_categoria:[{categoria:'Transporte',monto:150,cantidad:2}],
    categorias_totales:1,gastos_distintos:2,
    principales_gastos:expect.arrayContaining([expect.objectContaining({descripcion:'Nafta',monto:100})]),
  });
});

it('filters and paginates movements and returns only owned closures', async () => {
  expect(await read('caja_movimientos',{...period,tipo:'Gasto',estado:'Pagado',categoria:'transporte',medio:'Efectivo'}))
    .toMatchObject({total:1,pagina:1,items:[{descripcion:'Nafta',monto:100,estado:'Pagado'}]});
  expect(await read('caja_movimientos',{...period,pagina:2})).toMatchObject({total:5,items:[]});
  expect(await read('caja_cierres')).toMatchObject({total:1,items:[{efectivo_esperado:400,efectivo_contado:390,diferencia:-10}]});
});

it('rejects unavailable modules, malformed dates and invalid periods', async () => {
  await expect(read('caja_resumen',period,other)).rejects.toThrow('módulo');
  await expect(read('caja_resumen',{desde:'2026-11-30',hasta:'2026-11-01'})).rejects.toThrow('período');
  await expect(read('caja_resumen',{desde:'2024-01-01',hasta:'2026-01-01'})).rejects.toThrow('366');
  await expect(read('caja_movimientos',{...period,estado:'Inválido'})).rejects.toThrow('Filtros');
});

it('exposes reads only to the service role', async () => {
  await db.exec('SET ROLE authenticated');
  try { await expect(read('caja_resumen')).rejects.toThrow(); }
  finally { await db.exec('RESET ROLE'); }
  await db.exec('SET ROLE service_role');
  try { expect(await read('caja_resumen')).toMatchObject({gastos_pagados:150}); }
  finally { await db.exec('RESET ROLE'); }
});

it('allows explicitly selecting more than 20 registered tools for an agent', async () => {
  await db.query("SELECT set_config('test.uid',$1,false)",[owner]);
  const tools = Array.from({length:20},(_,i)=>'existing_'+(i+1)).concat(['caja_resumen','caja_movimientos','caja_cierres']);
  const data = {name:'Administración',goal:'Analizar caja',destination:'administracion',tools,model:'gpt-6-luna',effort:'xhigh'};
  const {rows} = await db.query<{data:{profiles:Array<{tools:string[]}>}}>(
    "SELECT public.ai_agent_profile_manage('create',NULL,$1::jsonb,NULL) AS data",[JSON.stringify(data)]);
  expect(rows[0].data.profiles[0].tools).toHaveLength(23);
  await expect(db.query("SELECT public.ai_agent_profile_manage('create',NULL,$1::jsonb,NULL)",
    [JSON.stringify({...data,tools:['unknown']})])).rejects.toThrow();
});

it('reads other business modules with owner isolation and optional periods', async () => {
  expect(await read('presupuestos_listar')).toMatchObject({total:1,items:[{numero:'P-1',total:120}]});
  expect(await read('proveedores_buscar',{texto:'Contacto'})).toMatchObject({total:1,items:[{nombre:'Proveedor'}]});
  expect(await read('compras_proveedor_listar')).toMatchObject({total:1,items:[{referencia:'Ref'}]});
  expect(await read('ingresos_stock_listar')).toMatchObject({total:1,items:[{cantidad:2,precio_compra:40}]});
  expect(await read('cuenta_cliente_movimientos',{...period,customer_id:'90000000-0000-4000-8000-000000000001'}))
    .toMatchObject({total:1,items:[{cliente:'Cliente',monto:35}]});
  await expect(read('presupuestos_listar',{desde:'2026-11-01'})).rejects.toThrow('ambas fechas');
  await expect(read('proveedores_buscar',{},other)).rejects.toThrow('módulo');
});
