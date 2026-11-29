import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const migration = readFileSync(resolve(process.cwd(), 'supabase/migrations/20261129183804_audit_trail_search_pagination.sql'), 'utf8');
const optimizationMigration = readFileSync(resolve(process.cwd(), 'supabase/migrations/20261129184340_audit_trail_page_query_optimization.sql'), 'utf8');
const rlsPerformanceMigration = readFileSync(resolve(process.cwd(), 'supabase/migrations/20261129193430_audit_trail_rls_guard_performance.sql'), 'utf8');
const emptySearchGuardMigration = readFileSync(resolve(process.cwd(), 'supabase/migrations/20261129194741_audit_trail_empty_search_guard.sql'), 'utf8');
const owner = '20000000-0000-4000-8000-000000000001';
const otherOwner = '20000000-0000-4000-8000-000000000002';

describe('audit trail search and pagination migration', () => {
  it('returns only one lightweight page and can find and summarize an old change', async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE ROLE authenticated;
        CREATE SCHEMA auth;
        CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
          SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
        $$;
        CREATE FUNCTION public.suspension_business_read_allowed(p_identifier text) RETURNS boolean
          LANGUAGE sql STABLE AS $$
            SELECT auth.uid() = p_identifier::uuid
              AND current_setting('app.business_suspended', true) IS DISTINCT FROM 'true'
          $$;
        GRANT USAGE ON SCHEMA auth TO authenticated;
        GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
        CREATE TABLE public.audit_events (
          id uuid PRIMARY KEY, user_id uuid NOT NULL, actor_uid uuid,
          action text NOT NULL, entity_type text NOT NULL, entity_id text,
          metadata jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL
        );
        ALTER TABLE public.audit_events ENABLE ROW LEVEL SECURITY;
        CREATE POLICY audit_events_select ON public.audit_events FOR SELECT USING (user_id = auth.uid());
        CREATE POLICY suspension_read_guard ON public.audit_events AS RESTRICTIVE FOR SELECT TO authenticated
          USING (public.suspension_business_read_allowed(user_id::text));
        GRANT SELECT ON public.audit_events TO authenticated;
        INSERT INTO public.audit_events (id, user_id, actor_uid, action, entity_type, entity_id, metadata, created_at)
        SELECT
          ('00000000-0000-0000-0000-' || lpad(event_number::text, 12, '0'))::uuid,
          '${owner}', '${owner}', 'update', 'products', 'product-' || event_number,
          jsonb_build_object('before', jsonb_build_object('name', CASE WHEN event_number = 60 THEN 'Reloj smartwatch' ELSE 'Producto ' || event_number END, 'stock', CASE WHEN event_number = 60 THEN 1 ELSE event_number END),
            'after', jsonb_build_object('name', CASE WHEN event_number = 60 THEN 'Reloj smartwatch' ELSE 'Producto ' || event_number END, 'stock', CASE WHEN event_number = 60 THEN 0 ELSE event_number END)),
          now() - make_interval(days => event_number)
        FROM generate_series(1, 60) AS event_number;
        INSERT INTO public.audit_events (id, user_id, actor_uid, action, entity_type, entity_id, metadata, created_at)
        VALUES ('00000000-0000-0000-0000-000000000061', '${otherOwner}', '${otherOwner}', 'insert', 'products', 'private', '{"after":{"name":"Secreto"}}', now());
      `);
      await db.exec(migration);
      await db.exec(optimizationMigration);
      await db.exec(rlsPerformanceMigration);
      await db.exec(emptySearchGuardMigration);
      await db.query(`SET ROLE authenticated`);
      await db.query(`SELECT set_config('request.jwt.claim.sub', '${owner}', false)`);
      await db.query(`SELECT set_config('app.business_suspended', 'false', false)`);

      const firstPage = await db.query<{
        id: string; total_count: string; metadata: unknown; range_from: string; range_to: string;
      }>(`SELECT id, total_count, metadata, range_from, range_to FROM public.search_audit_events(p_limit => 50, p_offset => 0)`);
      expect(firstPage.rows).toHaveLength(50);
      expect(Number(firstPage.rows[0].total_count)).toBe(60);
      expect(firstPage.rows[0].metadata).toBeNull();
      expect(new Date(firstPage.rows[0].range_from).getTime()).toBeLessThan(new Date(firstPage.rows[0].range_to).getTime());
      const emptySearch = await db.query<{ id: string; total_count: string }>(
        `SELECT id, total_count FROM public.search_audit_events(p_search => '', p_limit => 50, p_offset => 0)`,
      );
      expect(emptySearch.rows).toHaveLength(50);
      expect(Number(emptySearch.rows[0].total_count)).toBe(60);

      const oldEvent = await db.query<{
        subject: string; detail_state: string; changes: Array<{ field: string; before: number; after: number }>;
      }>(`SELECT subject, detail_state, changes FROM public.search_audit_events(p_search => 'Reloj smartwatch', p_limit => 50)`);
      expect(oldEvent.rows).toEqual([{
        subject: 'Reloj smartwatch',
        detail_state: 'changed',
        changes: [{ field: 'stock', before: 1, after: 0 }],
      }]);

      const details = await db.query<{ metadata: { before: { stock: number }; after: { stock: number } } }>(
        `SELECT metadata FROM public.search_audit_events(p_search => 'Reloj smartwatch', p_include_details => true)`,
      );
      expect(details.rows[0].metadata.before.stock).toBe(1);
      expect(details.rows[0].metadata.after.stock).toBe(0);
      const facets = await db.query<{ facet_type: string; facet_value: string }>(`SELECT facet_type, facet_value FROM public.get_audit_event_facets()`);
      expect(facets.rows.some((facet) => facet.facet_type === 'actor' && facet.facet_value === owner)).toBe(true);
      expect(facets.rows.some((facet) => facet.facet_value === otherOwner)).toBe(false);

      await db.query(`SELECT set_config('app.business_suspended', 'true', false)`);
      const suspendedPage = await db.query(`SELECT id FROM public.search_audit_events(p_limit => 50)`);
      expect(suspendedPage.rows).toHaveLength(0);
    } finally {
      await db.close();
    }
  }, 15_000);
});
