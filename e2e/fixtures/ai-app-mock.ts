import { type Page, type Route } from '@playwright/test';

const OWNER_ID = '10000000-0000-4000-8000-000000000001';
const PRODUCT_ID = '20000000-0000-4000-8000-000000000001';
const PROJECT_URL = 'https://rivastock-test.invalid';
const PHOTO_URL = `${PROJECT_URL}/storage/v1/object/public/assets/${OWNER_ID}/products/${PRODUCT_ID}/front.webp`;
const now = new Date().toISOString();

type Modules = { ai: boolean; knowledge: boolean; automation: boolean };

function fixtureSession() {
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return {
    access_token: `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: OWNER_ID, exp: expiresAt, role: 'authenticated' })}.fixture`,
    refresh_token: 'fixture-refresh-token',
    expires_at: expiresAt,
    expires_in: 3600,
    token_type: 'bearer',
    user: { id: OWNER_ID, email: 'mobile-ai@example.test', aud: 'authenticated', app_metadata: {}, user_metadata: { display_name: 'Dueño QA', password_set: true }, created_at: now },
  };
}

function task(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    user_id: OWNER_ID,
    provider: 'codex',
    task_type: 'text_generation',
    input: 'Prepará una respuesta para un proveedor.',
    output: null,
    error: null,
    status: 'completed',
    include_business_context: false,
    include_project_context: false,
    model_id: 'gpt-6-luna',
    reasoning_effort: 'low',
    created_at: now,
    started_at: now,
    completed_at: now,
    attempt_count: 1,
    ...overrides,
  };
}

function chat(id: string, title: string, preview: string, provider: 'codex' | 'mock' = 'codex') {
  return {
    id,
    provider,
    title,
    model_id: provider === 'codex' ? 'gpt-6-luna' : null,
    reasoning_effort: provider === 'codex' ? 'low' : null,
    created_at: now,
    updated_at: now,
    last_message_at: now,
    last_message_preview: preview,
    has_pending_job: false,
  };
}

export async function mockRiva(page: Page, modules: Modules = { ai: true, knowledge: true, automation: true }, empty = false) {
  const chats = empty ? [] : [
    { ...chat('chat-cameras', '[QA] Stock de cámaras', '¿Cuántas cámaras quedan?'), has_pending_job: true },
    chat('chat-chargers', '[QA] Reposición', 'Consultas sobre cargadores.'),
  ];
  const jobs = empty ? [] : [
    task('task-text', { input: 'Prepará una respuesta breve para el proveedor.', output: 'La respuesta está preparada.' }),
    task('task-failed', {
      task_type: 'fb_copywriting',
      input: JSON.stringify({ product: { name: 'Cable USB C', category: 'Cargadores', price: 1200 }, condition: 'new' }),
      output: null,
      error: 'La PC se desconectó antes de responder.',
      status: 'failed',
      completed_at: null,
      attempt_count: 1,
    }),
    task('task-pending', { input: 'Revisar el pedido actual.', output: null, status: 'pending', completed_at: null }),
  ];
  const calls: Array<{ action: string; body: Record<string, unknown> }> = [];
  const organization=new Map<string,{pinned:boolean;archived:boolean;project:string|null;agent_id?:string;agent_name?:string}>();
  const chatMessages = new Map<string, { chat: ReturnType<typeof chat>; messages: Array<Record<string, unknown>>; jobs: Array<Record<string, unknown>> }>();
  const readChatDetail = (id: string) => chatMessages.get(id) ?? {
    chat: chats.find((item) => item.id === id) ?? chat(id, '[QA] Chat', 'Pregunta de prueba.'),
    messages: [{ id: `${id}-message`, job_id: `${id}-job`, role: 'user', content: '¿Cuántas cámaras quedan?', created_at: now }],
    jobs: [],
    has_older:id==='chat-cameras',
  };

  await page.route('**/*', async (route: Route) => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return route.continue();
    if (url.hostname !== 'rivastock-test.invalid') return route.abort();
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      'access-control-allow-headers': 'authorization,apikey,content-type,prefer,x-client-info,accept-profile,content-profile,range',
      'access-control-expose-headers': 'content-range',
    };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const fulfill = (options: Parameters<Route['fulfill']>[0]) => route.fulfill({ ...options, headers: { ...headers, ...options?.headers } });

    const path = url.pathname;
    const method = route.request().method();
    const body = method === 'POST' ? (route.request().postDataJSON() as Record<string, unknown> | null) ?? {} : {};
    if (path.endsWith('/rpc/ai_agent_profile_manage')) return fulfill({json:{profiles:[
      {id:'agent-inventory',name:'Inventario',goal:'Consultar productos',destination:'stock',status:'active',
        model:'gpt-6-luna',effort:'xhigh',tools:['productos_buscar'],revision:1},
    ]}});
    if (path.endsWith('/rpc/ai_chat_agent_manage')) return fulfill({json:null});
    if (path.endsWith('/rpc/ai_workspace_chat_list')) {
      const search=String(body.p_search??'').toLowerCase();
      const items=chats.map(c=>({...c,pinned:false,archived:false,project:null,agent_id:null,agent_name:null,...organization.get(c.id)}))
        .filter(c=>c.title.toLowerCase().includes(search) && c.archived===Boolean(body.p_archived)
          && (!body.p_agent||c.agent_id===body.p_agent) && (!body.p_project||c.project===body.p_project));
      return fulfill({json:{chats:items,has_more:false,next_offset:items.length}});
    }
    if (path.endsWith('/rpc/ai_workspace_chat_organize')) {
      calls.push({action:'organize',body});
      organization.set(String(body.p_chat),{...organization.get(String(body.p_chat)),pinned:Boolean(body.p_pinned),
        archived:Boolean(body.p_archived),project:body.p_project as string|null});
      return fulfill({json:null});
    }
    if (path.endsWith('/rpc/ai_workspace_send_new')) {
      calls.push({action:'agent_send',body});
      const id='chat-agent-new', jobId='job-agent-new';
      const created=chat(id,String(body.p_input).slice(0,80),String(body.p_input));
      const completed=task(jobId,{status:'completed',output:'Respuesta de prueba.',chat_id:id});
      chats.unshift(created);organization.set(id,{pinned:false,archived:false,project:null,agent_id:String(body.p_profile),agent_name:'Inventario'});
      chatMessages.set(id,{chat:created,jobs:[completed],messages:[
        {id:'u-agent',job_id:jobId,role:'user',content:body.p_input,created_at:now},
        {id:'a-agent',job_id:jobId,role:'assistant',content:'Respuesta de prueba.',created_at:now},
      ]});
      return fulfill({json:{chat_id:id,job:completed}});
    }
    if (path === '/functions/v1/ai-bridge' && method === 'POST') {
      const action = String(body.action ?? '');
      calls.push({ action, body });
      if (action === 'status') return fulfill({ json: { state: 'idle', paired: true, legacy: false, last_seen_at: now, device: { id: 'device', name: 'PC de prueba' }, codex_configured: true } });
      if (action === 'recent') {
        const older = Boolean(body.before);
        return fulfill({ json: {
          jobs: older ? [task('task-older', { input: 'Consultar el pedido de la semana anterior.' })] : jobs,
          knowledge_organize_jobs: [],
          finished_task_count: jobs.filter((item) => item.status === 'completed' || item.status === 'failed').length,
          counts: { all: empty ? 0 : 12 + Math.max(jobs.length - 3, 0), in_progress: empty ? 0 : 1, failed: empty ? 0 : 1, knowledge_review: 0 },
          has_more: !older && !empty,
          next_before: older || empty ? null : { created_at: now, id: 'task-text' },
        } });
      }
      if (action === 'chat_list') return fulfill({ json: {
        chats,
        total_count: chats.length,
        older_than_30_days_count: 0,
        recent_cutoff: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
        has_more: false,
        next_offset: chats.length,
      } });
      if (action === 'chat_get' && body.before) {
        calls.push({action:'chat_history',body});
        return fulfill({json:{messages:[{id:'older-message',job_id:'older-job',role:'user',content:'Consulta anterior de prueba',created_at:'2026-01-01T12:00:00Z'}],jobs:[],action_requests:[],has_older:false}});
      }
      if (action === 'chat_get') return fulfill({ json: readChatDetail(String(body.chat_id)) });
      if (action === 'chat_send') {
        const chatId = 'chat-new';
        const jobId = 'job-chat-new';
        const created = chat(chatId, String(body.input).slice(0, 80), String(body.input), body.provider === 'mock' ? 'mock' : 'codex');
        const completedJob = task(jobId, {
          task_type: 'text_generation',
          provider: body.provider,
          input: body.input,
          output: '[QA] Respuesta simulada desde la conversación.',
          status: 'completed',
          model_id: body.provider === 'mock' ? null : body.model_id,
          reasoning_effort: body.provider === 'mock' ? null : body.reasoning_effort,
          chat_id: chatId,
        });
        const messages = [
          { id: `${jobId}-user`, job_id: jobId, role: 'user', content: body.input, created_at: now },
          { id: `${jobId}-assistant`, job_id: jobId, role: 'assistant', content: completedJob.output, created_at: now },
        ];
        chats.unshift(created);
        chatMessages.set(chatId, { chat: created, messages, jobs: [completedJob] });
        return fulfill({ json: { chat_id: chatId, job: completedJob } });
      }
      if (action === 'chat_delete') {
        const index = chats.findIndex((item) => item.id === body.chat_id);
        if (index >= 0) chats.splice(index, 1);
        return fulfill({ json: { deleted: true } });
      }
      if (action === 'retry') {
        const retried = task('task-retried', { input: 'Reintentar la redacción de Cable USB C.', status: 'pending', output: null, completed_at: null, attempt_count: 0 });
        jobs.unshift(retried);
        return fulfill({ json: { job: retried } });
      }
      if (action === 'create') {
        const created = task('task-created', {
          provider: body.provider,
          input: body.input,
          status: 'pending',
          output: null,
          completed_at: null,
          model_id: body.model_id,
          reasoning_effort: body.reasoning_effort,
        });
        jobs.unshift(created);
        return fulfill({ json: { job: created } });
      }
      if (action === 'get') {
        const found = jobs.find((item) => item.id === body.job_id) ?? task(String(body.job_id), { status: 'pending', output: null, completed_at: null });
        return fulfill({ json: { job: found } });
      }
      if (action === 'task_delete' || action === 'tasks_delete_all') return fulfill({ json: { deleted_count: 1 } });
      return fulfill({ json: {} });
    }

    if (path === '/auth/v1/user') return fulfill({ json: fixtureSession().user });
    if (path.endsWith('/rpc/get_owner_profile')) return fulfill({ json: [{ id: OWNER_ID, role: 'admin', business_name: 'QA Negocio', business_name_lower: 'qa negocio', display_name: 'Dueño QA', currency_symbol: '$', dark_mode: false, onboarding_completed_at: now, created_at: now }] });
    if (path.endsWith('/rpc/is_platform_admin')) return fulfill({ json: false });
    if (path.endsWith('/rpc/my_business_plan')) return fulfill({ json: { plan_code: modules.automation ? 'pro' : 'base', plan_name: modules.automation ? 'RivaStock IA' : 'RivaStock', status: 'active', limits: { modules } } });
    if (path.endsWith('/rpc/get_public_catalog_products') || path.endsWith('/rpc/get_public_inventory_owner_labels')) return fulfill({ json: [] });
    if (path.endsWith('/rpc/')) return fulfill({ json: null });
    if (path === '/rest/v1/collaborators' || path === '/rest/v1/inventory_owner_memberships' || path === '/rest/v1/inventory_owners') return fulfill({ json: [] });
    if (path === '/rest/v1/inventory_operation_settings') return fulfill({ json: { holdings_enabled: false } });
    if (path === '/rest/v1/ai_function_settings' || path === '/rest/v1/knowledge_ai_proposals' || path === '/rest/v1/knowledge_documents'
      || path === '/rest/v1/ai_job_knowledge_sources' || path === '/rest/v1/ai_memory_events' || path === '/rest/v1/ai_memories') return fulfill({ json: [] });
    if (path === '/rest/v1/products') return fulfill({ json: [{
      id: PRODUCT_ID, user_id: OWNER_ID, name: '[QA] Cámara WiFi', category: 'Seguridad', description: 'Cámara de prueba',
      sale_price: 50000, purchase_price: 30000, stock: 2, min_stock: 0, image_url: PHOTO_URL, images: [PHOTO_URL],
      show_in_catalog: true, created_at: now, updated_at: now,
    }] });
    if (path.endsWith('/rpc/request_fb_copywriting')) {
      calls.push({ action: 'request_fb_copywriting', body });
      return fulfill({ json: 'task-copywriting' });
    }
    if (path.endsWith('/rpc/request_fb_photo_review')) {
      calls.push({ action: 'request_fb_photo_review', body });
      return fulfill({ json: 'task-photo-review' });
    }
    if (path === '/rest/v1/profiles') return fulfill({ json: [{ id: OWNER_ID, business_name: 'QA Negocio', onboarding_completed_at: now }] });
    if (path === '/storage/v1/object/public/assets/' || path.includes('/storage/v1/')) return fulfill({ status: 200, contentType: 'image/webp', body: Buffer.from('fixture') });
    return fulfill({ json: [] });
  });

  await page.addInitScript((session) => localStorage.setItem('rivastock-auth', JSON.stringify(session)), fixtureSession());
  return { calls, chats, jobs };
}
