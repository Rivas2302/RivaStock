import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parseCodexUsage } from '../../supabase/functions/_shared/codexUsage';

it('validates and projects only bounded usage data', () => {
  const r = { state: 'chatgpt', email: 'a@example.com', plan: 'plus', allowed: null,
    windows: [{ used_percent: 35, window_minutes: 300, resets_at: 1800000000, token: 'secret' }], token: 'secret' };
  expect(parseCodexUsage(r)).toEqual({ state: 'chatgpt', email: 'a@example.com', plan: 'plus', allowed: null,
    windows: [{ used_percent: 35, window_minutes: 300, resets_at: 1800000000 }] });
  expect(parseCodexUsage({ ...r, windows: [{ used_percent: -1 }] })).toBeNull();
  expect(parseCodexUsage({ ...r, state: 'signed_out' })).toBeNull();
  expect(parseCodexUsage({ ...r, windows: Array(3).fill(r.windows[0]) })).toBeNull();
});

it('restricts usage reads to the business owner and denies client writes', async () => {
  const db = new PGlite();
  const owner = '10000000-0000-4000-8000-000000000001';
  const device = '20000000-0000-4000-8000-000000000001';
  try {
    await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth;"
      + "CREATE TABLE auth.users(id uuid primary key); CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.uid', true),'')::uuid $$;"
      + "CREATE TABLE public.collaborators(user_uid uuid, revoked_at timestamptz);"
      + "CREATE TABLE public.ai_bridge_devices(id uuid primary key);"
      + "GRANT USAGE ON SCHEMA auth TO authenticated; GRANT SELECT ON public.collaborators TO authenticated;");
    await db.exec(readFileSync(new URL('../../supabase/migrations/20261228020000_ai_bridge_codex_usage.sql', import.meta.url), 'utf8'));
    await db.query('INSERT INTO auth.users VALUES ($1)', [owner]);
    await db.query('INSERT INTO public.ai_bridge_devices VALUES ($1)', [device]);
    await db.query("INSERT INTO public.ai_bridge_codex_usage VALUES ($1,$2,'{}',now())", [device, owner]);
    await db.query("SELECT set_config('test.uid',$1,false)", [owner]);
    await db.exec('SET ROLE authenticated');
    expect((await db.query('SELECT * FROM public.ai_bridge_codex_usage')).rows).toHaveLength(1);
    await expect(db.query('DELETE FROM public.ai_bridge_codex_usage')).rejects.toThrow();
    await db.exec('RESET ROLE');
    await db.query('INSERT INTO public.collaborators VALUES ($1,null)', [owner]);
    await db.exec('SET ROLE authenticated');
    expect((await db.query('SELECT * FROM public.ai_bridge_codex_usage')).rows).toHaveLength(0);
  } finally { await db.close(); }
}, 30000);
