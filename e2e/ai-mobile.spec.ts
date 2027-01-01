import { expect, test } from '@playwright/test';
import { mockRiva } from './fixtures/ai-app-mock';

test('mobile home fits a 360×740 phone viewport without horizontal overflow', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'chromium', 'Mobile layout checks run in Android and iPhone projects.');
  await mockRiva(page);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: /Buen día|Buenas tardes|Buenas noches/ })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Accesos rápidos' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await testInfo.attach(`${testInfo.project.name}-home-360x740`, { body: await page.screenshot(), contentType: 'image/png' });
});

test('mobile tasks: filters, pagination, detail, retry, new task and product task', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'chromium', 'Mobile interaction scenarios run in Android and iPhone projects.');
  const { calls } = await mockRiva(page);
  await page.goto('/ia?view=tasks');
  await expect(page.getByRole('button', { name: 'Todas · 12' })).toBeVisible();
  await page.getByRole('button', { name: 'Con error · 1' }).click();
  const retryButton = page.getByRole('button', { name: 'Reintentar: Publicación: Cable USB C' });
  await expect(retryButton).toBeVisible();
  await retryButton.click();
  await expect.poll(() => calls.filter((call) => call.action === 'retry')).toHaveLength(1);
  await page.getByRole('button', { name: /^Todas ·/ }).click();
  await page.getByRole('button', { name: 'Abrir tarea: Texto: Prepará una respuesta breve para el proveedor.' }).click();
  await expect(page.getByLabel('Detalle de tarea de IA')).toBeVisible();
  await expect(page.getByText('La respuesta está preparada.')).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('button', { name: 'Ver 9 tareas anteriores' })).toBeVisible();
  await page.getByRole('button', { name: 'Ver 9 tareas anteriores' }).click();
  await expect(page.getByText('Consultar el pedido de la semana anterior.')).toBeVisible();

  await page.getByRole('button', { name: 'Nueva tarea' }).click();
  await page.getByLabel('Contale qué necesitás').fill('[QA] Prepará una respuesta corta para un proveedor.');
  await page.getByRole('button', { name: 'Abrir ajustes del modelo y razonamiento' }).click();
  const settings = page.getByRole('dialog', { name: 'Ajustes de esta tarea' });
  await settings.getByRole('button', { name: /GPT-6\.1 Sol/ }).click();
  await settings.getByRole('button', { name: 'Listo' }).click();
  await page.getByRole('button', { name: 'Enviar a mi PC' }).click();
  await expect(page.getByLabel('Detalle de tarea de IA')).toBeVisible();
  expect(calls.find((call) => call.action === 'create')?.body).toMatchObject({ input: '[QA] Prepará una respuesta corta para un proveedor.', model_id: 'gpt-6.1-sol' });
  await page.goBack();
  await page.getByRole('button', { name: 'Cerrar nueva tarea' }).click();
  await page.getByRole('button', { name: 'Nueva tarea' }).click();
  await page.getByRole('radio', { name: /Publicación para Facebook/ }).click();
  await page.getByRole('button', { name: /\[QA\] Cámara WiFi/ }).click();
  await page.getByRole('button', { name: 'Enviar a mi PC' }).click();
  await expect.poll(() => calls.filter((call) => call.action === 'request_fb_copywriting')).toHaveLength(1);
  await expect(page).toHaveURL(/task=task-copywriting/);
  await expect(page.getByLabel('Detalle de tarea de IA')).toBeVisible();
  await testInfo.attach(`${testInfo.project.name}-mobile-tasks`, { body: await page.screenshot(), contentType: 'image/png' });
});

test('mobile new task only shows types enabled by the business modules', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'chromium', 'Mobile interaction scenarios run in Android and iPhone projects.');
  await mockRiva(page, { ai: true, knowledge: false, automation: false });
  await page.goto('/ia?view=tasks&new=1');
  await expect(page.getByRole('radio')).toHaveCount(1);
  await expect(page.getByRole('radio', { name: /Texto libre/ })).toBeVisible();
  await expect(page.getByText('Publicación para Facebook')).toHaveCount(0);
  await expect(page.getByText('Revisar fotos')).toHaveCount(0);
});

test('iPhone AI workspace keeps installation hints away from its controls', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone-mobile-ai', 'Checks the iPhone installation hint.');
  await mockRiva(page);
  await page.goto('/ia?view=tasks');
  await expect(page.getByRole('button', { name: 'Nueva tarea' })).toBeVisible();
  // The iPhone hint normally appears after 1.2 seconds.
  await page.waitForTimeout(1500);
  await expect(page.getByRole('note', { name: 'Instalar RivaStock en iPhone' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Nueva tarea' }).click();
  await expect(page.getByLabel('Contale qué necesitás')).toBeVisible();
});
