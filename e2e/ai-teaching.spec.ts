import { expect, test, type Page } from '@playwright/test';

type Turn = { id: string; instruction: string; reply: string | null; proposal: string | null;
  status: string; replaces_id: string | null; expires_at?: string };
async function fixture(page: Page) {
  const turns: Turn[] = [];
  const calls: Array<{ name: string; body: Record<string, unknown> }> = [];
  let draft = { text: '', replace_id: null as string | null, revision: 0 };
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'authorization,apikey,content-type,prefer,x-client-info,accept-profile,content-profile' };
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1') return route.continue();
    if (url.hostname !== 'rivastock-test.invalid') return route.abort();
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const name = url.pathname.split('/').pop()!;
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    calls.push({ name, body });
    const reply = (json: unknown, status = 200) => route.fulfill({ status, headers, json });
    if (name === 'ai_training_draft_manage') {
      if ('p_text' in body) {
        if (body.p_revision !== draft.revision) return reply({ message: 'El borrador cambió.' }, 409);
        draft = { text: String(body.p_text), replace_id: body.p_replace as string | null, revision: draft.revision + 1 };
      }
      return reply(draft);
    }
    if (name === 'ai_teaching_approve_until') {
      const turn = turns.find(t => t.id === body.p_id && t.status === 'proposed');
      if (!turn || Date.parse(String(body.p_expires_at)) <= Date.now()) return reply({ message: 'Vencimiento inválido.' }, 400);
      turn.status = 'approved'; turn.expires_at = String(body.p_expires_at);
      return reply(turns);
    }
    if (name !== 'omni_training_manage' && name !== 'ai_training_proposal_edit') return route.abort();
    if (name === 'ai_training_proposal_edit') {
      const turn = turns.find(t => t.id === body.p_id);
      if (!turn || turn.proposal !== body.p_expected) return reply({ message: 'La propuesta cambió.' }, 409);
      turn.proposal = String(body.p_proposal);
      return reply({ ok: true });
    }
    if (body.p_action === 'submit') {
      if (String(body.p_text).startsWith('¿')) {
        turns.push({ id: 'turn-' + (turns.length + 1), instruction: String(body.p_text),
          reply: 'Podés ofrecer retiro en el local.', proposal: null, status: 'answered', replaces_id: null });
        return reply(turns);
      }
      turns.push({ id: 'turn-' + (turns.length + 1), instruction: String(body.p_text),
        reply: 'Revisá la propuesta.', proposal: 'Ofrecer retiro en el local.',
        status: 'proposed', replaces_id: body.p_id as string | null });
    } else if (['approve', 'reject', 'archive'].includes(String(body.p_action))) {
      const turn = turns.find(t => t.id === body.p_id);
      if (!turn) return reply({ message: 'Enseñanza inválida.' }, 400);
      turn.status = body.p_action === 'approve' ? 'approved' : body.p_action === 'reject' ? 'rejected' : 'superseded';
    } else if (body.p_action !== 'list') return reply({ message: 'Acción inválida.' }, 400);
    return reply(turns);
  });
  await page.goto('/e2e/fixtures/ai-teaching.html');
  await expect(page.getByLabel('Mensaje de entrenamiento')).toBeEnabled();
  return { calls, turns };
}

test('una enseñanza puede aprobarse con vencimiento explícito', async ({ page }) => {
  const { calls, turns } = await fixture(page);
  await page.getByLabel('Mensaje de entrenamiento').fill('Ofrecé retiro durante enero.');
  await page.getByRole('button', { name: 'Enviar al asistente' }).click();
  await page.getByLabel('Vencimiento opcional, hora de este dispositivo').fill('2099-01-01T12:00');
  await page.getByRole('button', { name: 'Aprobar' }).click();
  await expect(page.getByText(/Activa · vence el/)).toBeVisible();
  expect(turns[0].status).toBe('approved');
  const call = calls.find(c => c.name === 'ai_teaching_approve_until');
  expect(call?.body.p_id).toBe('turn-1');
  expect(Date.parse(String(call?.body.p_expires_at))).toBeGreaterThan(Date.now());
  expect(calls.some(c => c.body.p_action === 'approve')).toBe(false);
});

test('una enseñanza se edita y requiere aprobación explícita', async ({ page }) => {
  const { calls, turns } = await fixture(page);
  await page.getByLabel('Mensaje de entrenamiento').fill('Ofrecé retiro en el local.');
  await page.getByRole('button', { name: 'Enviar al asistente' }).click();
  await expect(page.getByText('Ofrecer retiro en el local.')).toBeVisible();
  expect(turns[0].status).toBe('proposed');
  expect(calls.some(c => c.body.p_action === 'approve')).toBe(false);
  await page.getByRole('button', { name: 'Editar', exact: true }).click();
  await page.getByLabel('Editar propuesta').fill('Preguntar si prefiere retirar.');
  await page.getByRole('button', { name: 'Guardar propuesta' }).click();
  await expect(page.getByText('Preguntar si prefiere retirar.')).toBeVisible();
  await page.getByRole('button', { name: 'Aprobar' }).click();
  await expect(page.getByText('Activa', { exact: true })).toBeVisible();
  expect(turns[0].status).toBe('approved');
  expect(calls.find(c => c.name === 'ai_training_proposal_edit')?.body).toMatchObject({
    p_id: 'turn-1', p_expected: 'Ofrecer retiro en el local.', p_proposal: 'Preguntar si prefiere retirar.',
  });
});

test('descartar y corregir no activan propuestas nuevas', async ({ page }) => {
  const { turns } = await fixture(page);
  const send = async (text: string) => {
    await page.getByLabel('Mensaje de entrenamiento').fill(text);
    await page.getByRole('button', { name: 'Enviar al asistente' }).click();
  };
  await send('Primera propuesta.');
  await page.getByRole('button', { name: 'Descartar' }).click();
  await expect(page.getByText('Descartada', { exact: true })).toBeVisible();
  await send('Segunda propuesta.');
  await page.getByRole('button', { name: 'Aprobar' }).click();
  await page.getByRole('button', { name: 'Corregir' }).click();
  await expect(page.getByText('Corrigiendo una enseñanza activa.')).toBeVisible();
  await page.getByLabel('Mensaje de entrenamiento').fill('Preguntá por envío o retiro.');
  await page.getByRole('button', { name: 'Enviar al asistente' }).click();
  await expect(page.getByRole('button', { name: 'Aprobar' })).toBeVisible();
  expect(turns.map(t => t.status)).toEqual(['rejected', 'approved', 'proposed']);
  expect(turns[2].replaces_id).toBe('turn-2');
});

test('una consulta de prueba no crea una regla y el borrador se recupera', async ({ page }) => {
  const { calls, turns } = await fixture(page);
  const input = page.getByLabel('Mensaje de entrenamiento');
  await input.fill('¿Cómo responderías si piden retiro?');
  await expect.poll(() => calls.some(c => c.name === 'ai_training_draft_manage' && c.body.p_text === '¿Cómo responderías si piden retiro?')).toBe(true);
  await page.reload();
  await expect(input).toHaveValue('¿Cómo responderías si piden retiro?');
  await page.getByRole('button', { name: 'Enviar al asistente' }).click();
  await expect(page.getByText('Podés ofrecer retiro en el local.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Aprobar' })).toHaveCount(0);
  expect(turns[0].status).toBe('answered');
  expect(calls.some(c => c.body.p_action === 'approve')).toBe(false);
});
