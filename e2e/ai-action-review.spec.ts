import { expect, test, type Page } from '@playwright/test';
import { createCommercialDatabase } from '../scripts/fixtures/ai-commercial-db.mjs';

const owner = '10000000-0000-4000-8000-000000000001';
const id = '30000000-0000-4000-8000-000000000001';

async function fixture(page: Page, options: { collaborator?: boolean; suspended?: boolean; fail?: boolean; failReload?: boolean; expire?: boolean;
  sql?: Awaited<ReturnType<typeof createCommercialDatabase>>; requestId?: string } = {}) {
  const calls: string[] = [];
  const now = new Date().toISOString();
  let status = 'pending';
  const expiresAt = new Date(Date.now() + 1800000).toISOString();
  let executed: string | null = null;
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const session = { access_token: `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: owner, exp, role: 'authenticated' })}.fixture`,
    refresh_token: 'fixture-refresh-token', expires_at: exp, expires_in: 3600, token_type: 'bearer',
    user: { id: owner, email: 'review@example.test', aud: 'authenticated', app_metadata: {}, user_metadata: { display_name: 'QA', password_set: true }, created_at: now } };
  await page.addInitScript(value => localStorage.setItem('rivastock-auth', JSON.stringify(value)), session);
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'authorization,apikey,content-type,prefer,x-client-info,accept-profile,content-profile,range' };
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1') return route.continue();
    if (url.hostname !== 'rivastock-test.invalid') return route.abort();
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const reply = (json: unknown, code = 200) => route.fulfill({ status: code, headers, json });
    const path = url.pathname;
    if (path === '/auth/v1/user') return reply(session.user);
    if (path.endsWith('/rpc/get_owner_profile')) return reply([{ id: owner, role: 'admin', business_name: 'QA', onboarding_completed_at: now }]);
    if (path.endsWith('/rpc/is_platform_admin')) return reply(false);
    if (path.endsWith('/rpc/my_business_plan')) return reply({ plan_code: 'pro', plan_name: 'RivaStock IA', status: options.suspended ? 'suspended' : 'active', limits: { modules: {} } });
    if (path === '/rest/v1/collaborators') return reply(options.collaborator ? { id: 'collaborator', owner_uid: owner, permissions: {} } : null);
    if (path === '/rest/v1/inventory_operation_settings') return reply({ holdings_enabled: false });
    if (path === '/rest/v1/profiles') return reply({ id: owner, display_name: 'QA' });
    if (path === '/rest/v1/inventory_owner_memberships' || path === '/rest/v1/inventory_owners') return reply([]);
    if (path.startsWith('/rest/v1/rpc/ai_action_')) {
      const name = path.split('/').pop()!;
      calls.push(name);
      const body = route.request().postDataJSON() as Record<string, unknown>;
      if (options.sql && name === 'ai_action_confirm') {
        if (body.p_request_id !== options.requestId) return reply({ message: 'ID incorrecto' }, 400);
        try { return reply(await options.sql.confirm(options.requestId)); }
        catch (error) { return reply({ message: error instanceof Error ? error.message : 'Error SQL' }, 400); }
      }
      if (body.p_request_id !== id) return reply({ message: 'ID incorrecto' }, 400);
      if (name === 'ai_action_confirm' && options.fail) return reply({ message: 'La propuesta cambió. Prepará una nueva.' }, 400);
      if (name === 'ai_action_confirm') { status = 'confirmed'; executed = now; }
      else if (name === 'ai_action_cancel') status = 'cancelled';
      else if (name === 'ai_action_undo') status = 'undone';
      else return route.abort();
      return reply({ ok: true });
    }
    if (path === '/rest/v1/ai_action_requests') {
      if (options.sql) {
        const row = await options.sql.q(`SELECT jsonb_build_object('id',id,'action_key',action_key,'source','internal',
          'params',params,'draft_content',draft_content,'status',action_state,'result',result,'undo',NULL,
          'expires_at',expires_at,'executed_at',executed_at,'error',NULL,'created_at',now()) x
          FROM ai_action_requests WHERE id=$1 AND user_id=$2`, [options.requestId, options.sql.owner]);
        return reply(row ? [row] : []);
      }
      if (options.failReload) return reply({ message: 'No disponible' }, 400);
      return reply([{ id, action_key: 'product.update', source: 'internal', params: {},
        draft_content: { summary: 'Cambiar el nombre del producto.', before: { nombre: 'Cámara A' }, after: { nombre: 'Cámara B' } },
        status, result: null, undo: status === 'confirmed' ? { available: true } : null, expires_at: expiresAt, executed_at: executed, error: null, created_at: now }]);
    }
    return route.abort();
  });
  const query = options.requestId ? '?request=' + options.requestId : options.expire ? '?expire=1' : '';
  await page.goto('/e2e/fixtures/ai-action-review.html' + query);
  await expect(page.getByRole('region', { name: 'Propuesta de cambio de IA' })).toBeVisible();
  return calls;
}

test('confirmar y deshacer requieren interacción explícita', async ({ page }) => {
  const calls = await fixture(page);
  await expect(page.getByRole('button', { name: 'Confirmar' })).toBeEnabled();
  await expect(page.getByText('Cámara A')).toBeVisible();
  await expect(page.getByText('Cámara B')).toBeVisible();
  expect(calls).toEqual([]);
  await page.getByRole('button', { name: 'Confirmar' }).click();
  await expect(page.getByText('Hecho', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Deshacer' }).click();
  await expect(page.getByText('Deshecho', { exact: true })).toBeVisible();
  expect(calls).toEqual(['ai_action_confirm', 'ai_action_undo']);
});

test('cancelar no ejecuta el cambio', async ({ page }) => {
  const calls = await fixture(page);
  await expect(page.getByRole('button', { name: 'Cancelar' })).toBeEnabled();
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await expect(page.getByText('Cancelada', { exact: true })).toBeVisible();
  expect(calls).toEqual(['ai_action_cancel']);
});

test('un colaborador no puede confirmar', async ({ page }) => {
  const calls = await fixture(page, { collaborator: true });
  await expect(page.getByText('Solo el dueño puede confirmar esta propuesta.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirmar' })).toBeDisabled();
  expect(calls).toEqual([]);
});

test('una confirmación fallida conserva el error aunque falle la recarga', async ({ page }) => {
  const calls = await fixture(page, { fail: true, failReload: true });
  await expect(page.getByRole('button', { name: 'Confirmar' })).toBeEnabled();
  await page.getByRole('button', { name: 'Confirmar' }).click();
  await expect(page.getByRole('alert')).toHaveText('La propuesta cambió. Prepará una nueva.');
  await expect(page.getByText('Hecho', { exact: true })).toHaveCount(0);
  expect(calls).toEqual(['ai_action_confirm']);
});

test('la propuesta vence sin recargar la página', async ({ page }) => {
  const calls = await fixture(page, { expire: true });
  await expect(page.getByText('Venció', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirmar' })).toHaveCount(0);
  expect(calls).toEqual([]);
});

test('una cuenta suspendida no puede confirmar', async ({ page }) => {
  const calls = await fixture(page, { suspended: true });
  await expect(page.getByRole('button', { name: 'Confirmar' })).toBeDisabled();
  expect(calls).toEqual([]);
});

for (const changePrice of [false, true]) {
  test(`confirmación comercial con PostgreSQL ${changePrice ? 'rechaza precio cambiado' : 'crea un único presupuesto'}`, async ({ page }) => {
    const sql = await createCommercialDatabase();
    try {
      await sql.scope(1, ['quote.create']);
      await sql.db.exec("UPDATE ai_agent_profiles SET status='active'");
      const proposal = await sql.propose();
      const calls = await fixture(page, { sql, requestId: proposal.request_id });
      await expect(page.getByRole('button', { name: 'Confirmar' })).toBeEnabled();
      expect(await sql.q('SELECT count(*)::int x FROM quotes')).toBe(0);
      if (changePrice) await sql.db.exec('UPDATE products SET sale_price=26000');
      await page.getByRole('button', { name: 'Confirmar' }).click();
      if (changePrice) {
        await expect(page.getByRole('alert')).toContainText('Los datos cambiaron');
        expect(await sql.q('SELECT count(*)::int x FROM quotes')).toBe(0);
      } else {
        await expect(page.getByText('Hecho', { exact: true })).toBeVisible();
        expect(await sql.q('SELECT count(*)::int x FROM quotes')).toBe(1);
        await sql.confirm(proposal.request_id);
        expect(await sql.q('SELECT count(*)::int x FROM quotes')).toBe(1);
      }
      expect(calls).toEqual(['ai_action_confirm']);
    } finally { await sql.db.close(); }
  });
}
