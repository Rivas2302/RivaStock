import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { mockRiva } from './fixtures/ai-app-mock';

for (const viewport of [{width:1280,height:900},{width:375,height:812}]) {
  for (const theme of ['light','dark'] as const) {
    test(`workspace navigation ${viewport.width} ${theme}`,async({page},info)=>{
      const {calls}=await mockRiva(page);
      await page.setViewportSize(viewport);
      await page.addInitScript(dark=>{
        localStorage.setItem('theme',dark?'dark':'light');
      },theme==='dark');
      await page.goto('/ia?view=chats');
      await expect(page.locator('html')).toHaveClass(new RegExp(theme));
      await expect(page.getByLabel('Buscar chats')).toBeVisible();
      const row=page.getByRole('button',{name:/\[QA\] Stock de cámaras/});
      await expect(row).toBeVisible();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      if(process.env.WORKSPACE_EVIDENCE_DIR){
        await mkdir(process.env.WORKSPACE_EVIDENCE_DIR,{recursive:true});
        await page.screenshot({path:join(process.env.WORKSPACE_EVIDENCE_DIR,`workspace-${viewport.width}-${theme}.png`)});
      }
      await info.attach('Lista de chats',{body:await page.screenshot(),contentType:'image/png'});
      await page.getByLabel('Buscar chats').fill('Reposición');
      await expect(row).toHaveCount(0);
      await page.getByLabel('Buscar chats').fill('');
      await expect(row).toBeVisible();
      await row.click();
      await expect(page).toHaveURL(/chat=chat-cameras/);
      await expect(page.getByText('¿Cuántas cámaras quedan?')).toBeVisible();
      if(process.env.WORKSPACE_EVIDENCE_DIR)await page.screenshot({
        path:join(process.env.WORKSPACE_EVIDENCE_DIR,`workspace-chat-${viewport.width}-${theme}.png`),
      });
      await page.getByRole('button',{name:'Cargar mensajes anteriores'}).click();
      await expect(page.getByText('Consulta anterior de prueba')).toBeAttached();
      expect(calls.filter(c=>c.action==='chat_history')).toHaveLength(1);
      await page.reload();
      await expect(page.getByText('¿Cuántas cámaras quedan?')).toBeVisible();
      await page.goBack();
      await expect(page.getByRole('button',{name:'Nuevo chat'})).toBeVisible();
      await page.getByRole('button',{name:'Nuevo chat'}).click();
      await page.getByLabel('Agente para este chat').selectOption('agent-inventory');
      const composer=page.getByLabel('Mensaje para la IA');
      await composer.fill('Buscá cámaras disponibles');
      await composer.press('Shift+Enter');
      await composer.type('Con stock actual');
      await composer.press('Enter');
      await expect.poll(()=>calls.filter(c=>c.action==='agent_send').length).toBe(1);
      expect(calls.find(c=>c.action==='agent_send')?.body).toMatchObject({
        p_profile:'agent-inventory',p_model:'gpt-6-luna',p_effort:'xhigh',
      });
      await expect(page).toHaveURL(/chat=chat-agent-new/);
    });
  }
}
