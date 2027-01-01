import { supabase } from './supabase';
import type { AIChatActionRequest } from './aiActions';
import type { ToolDeliverable } from '../../supabase/functions/_shared/aiToolDeliverable';

export type AIProviderId = 'mock' | 'codex' | 'claude';
export type CodexModelId = 'gpt-6-luna' | 'gpt-6.1-sol' | 'gpt-6-astra';
export type CodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';
export type AIJobStatus = 'pending' | 'processing' | 'completed' | 'failed';
export type AIBridgeState = 'offline' | 'idle' | 'busy';
export type CodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';
export interface AIBridgeSecurity {
  codex_sandbox: CodexSandboxMode;
  allow_project_root: boolean;
}

export interface AIBridgeStatus {
  state: AIBridgeState;
  last_seen_at: string | null;
  paired: boolean;
  legacy: boolean;
  device: { id: string; name: string } | null;
  security?: AIBridgeSecurity;
  control?: AIBridgeControlStatus | null;
  codex_usage?: {
    checked_at: string;
    report: {
      state: 'chatgpt' | 'signed_out' | 'api_key' | 'unavailable';
      email: string | null;
      plan: string | null;
      allowed: boolean | null;
      windows: Array<{ used_percent: number; window_minutes: number | null; resets_at: number | null }>;
    };
  } | null;
}

export type AIBridgeProfile = 'savings' | 'balanced' | 'performance';
export type AIBridgeControlAction = 'pause' | 'resume' | 'stop' | 'restart' | 'check' | 'update' | 'defer' | 'profile' | 'auto' | 'diagnose';
export interface AIBridgeControlStatus {
  state?: 'connected' | 'paused' | 'updating' | 'attention' | 'reconnecting';
  version?: string | null;
  availableVersion?: string | null;
  launcherVersion?: string | null;
  cpuPercent?: number | null;
  memoryBytes?: number | null;
  freeBytes?: number | null;
  uptimeSeconds?: number | null;
  signedUpdates?: boolean;
  deferredUntil?: string | null;
  pendingTasks?: number;
  events?: Array<{ code: string; at: string }>;
  history?: Array<{ version: string; result: 'installed' | 'rolled_back'; at: string }>;
  reportedAt: string | null;
  profile: AIBridgeProfile;
  autoUpdate: boolean;
  pending: boolean;
}

export interface AIBridgePairing {
  endpoint: string;
  security?: AIBridgeSecurity;
  pairing: {
    device_id: string;
    name: string;
    pairing_code: string;
    pairing_expires_at: string;
  };
}

export interface AIJob {
  id: string;
  provider: AIProviderId;
  task_type: 'text_generation' | 'knowledge_organize' | 'fb_copywriting' | 'fb_photo_review';
  input: string;
  output: string | null;
  status: AIJobStatus;
  error: string | null;
  include_business_context: boolean;
  include_project_context: boolean;
  model_id?: CodexModelId | null;
  reasoning_effort?: CodexReasoningEffort | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  attempt_count: number;
}

export interface AIChat {
  id: string;
  provider: AIProviderId;
  title: string;
  last_message_preview?: string | null;
  model_id: CodexModelId | null;
  reasoning_effort: CodexReasoningEffort | null;
  created_at: string;
  updated_at: string;
  last_message_at: string;
  has_pending_job?: boolean;
}

export interface AIChatPage {
  chats: AIChat[];
  totalCount: number;
  olderThan30DaysCount: number;
  recentCutoff: string;
  hasMore: boolean;
  nextOffset: number;
}

export interface AIHistorySettings {
  retention_days: number | null;
  updated_at: string | null;
}

export interface AIChatMessage {
  id: string;
  job_id: string;
  role: 'user' | 'assistant';
  content: string;
  created_at: string;
  action_request_ids?: string[];
}

export interface AIChatJob {
  id: string;
  provider?: AIProviderId;
  status: AIJobStatus;
  error: string | null;
  created_at: string;
  include_business_context?: boolean;
  include_project_context?: boolean;
  chat_history_count?: number;
  tool_calls?: AIChatToolCall[];
  timings?: Record<string, unknown>;
}

export interface AIChatToolCall {
  id?: string;
  tool: string;
  ok: boolean;
  row_count: number | null;
  error: string | null;
  created_at: string;
  deliverable?: ToolDeliverable | null;
}

export interface AIJobStream {
  job_id: string;
  seq: number;
  text: string;
  activity: { kind: 'thinking' | 'searching_web' | 'tool' | 'writing'; label: string; tool?: string };
  updated_at: string;
}

export interface AIChatDetail {
  chat: AIChat;
  messages: AIChatMessage[];
  jobs: AIChatJob[];
  has_older?: boolean;
  stream?: AIJobStream | null;
  action_requests?: AIChatActionRequest[];
}

export interface AIJobPageCursor {
  created_at: string;
  id: string;
}

export interface AIJobPageCounts {
  all: number;
  inProgress: number;
  failed: number;
  knowledgeReview: number;
}

export async function invoke<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('ai-bridge', { body });
  if (error) {
    let message = error.message || 'No se pudo conectar con el servicio de IA.';
    if (error.context instanceof Response) {
      try {
        const payload = await error.context.json() as { error?: string };
        if (payload.error) message = payload.error;
      } catch {
        // Keep the SDK's useful fallback message for non-JSON responses.
      }
    }
    throw new Error(message);
  }
  if (!data || typeof data !== 'object') throw new Error('El servicio de IA devolvió una respuesta inválida.');
  const payload = data as { error?: string };
  if (payload.error) throw new Error(payload.error);
  return data as T;
}

export async function createAIJob(
  input: string,
  provider: AIProviderId,
  idempotencyKey: string,
  context: {
    includeBusinessContext: boolean;
    includeProjectContext: boolean;
    modelId: CodexModelId;
    reasoningEffort: CodexReasoningEffort;
  },
): Promise<AIJob> {
  const result = await invoke<{ job: AIJob }>({
    action: 'create',
    idempotency_key: idempotencyKey,
    provider,
    input,
    include_business_context: context.includeBusinessContext,
    include_project_context: context.includeProjectContext,
    model_id: provider === 'codex' ? context.modelId : null,
    reasoning_effort: provider === 'codex' ? context.reasoningEffort : null,
  });
  return result.job;
}

export async function getAIJob(jobId: string): Promise<AIJob> {
  const result = await invoke<{ job: AIJob }>({ action: 'get', job_id: jobId });
  return result.job;
}

export async function retryAIJob(jobId: string, idempotencyKey: string): Promise<AIJob> {
  const result = await invoke<{ job: AIJob }>({
    action: 'retry',
    job_id: jobId,
    idempotency_key: idempotencyKey,
  });
  return result.job;
}

export async function getRecentAIJobs(options?: { limit?: number; before?: AIJobPageCursor | null }): Promise<{
  jobs: AIJob[];
  knowledgeOrganizeJobs: AIJob[];
  finishedTaskCount: number;
  counts?: AIJobPageCounts;
  hasMore?: boolean;
  nextBefore?: AIJobPageCursor | null;
}> {
  const result = await invoke<{
    jobs: AIJob[];
    knowledge_organize_jobs?: AIJob[];
    finished_task_count: number;
    counts?: { all: number; in_progress: number; failed: number; knowledge_review: number };
    has_more?: boolean;
    next_before?: AIJobPageCursor | null;
  }>({
    action: 'recent',
    ...(options ? {
      limit: options.limit ?? 10,
      before: options.before ?? null,
    } : {}),
  });
  return {
    jobs: result.jobs,
    knowledgeOrganizeJobs: result.knowledge_organize_jobs ?? [],
    finishedTaskCount: result.finished_task_count,
    ...(result.counts ? {
      counts: {
        all: result.counts.all,
        inProgress: result.counts.in_progress,
        failed: result.counts.failed,
        knowledgeReview: result.counts.knowledge_review,
      },
      hasMore: result.has_more ?? false,
      nextBefore: result.next_before ?? null,
    } : {}),
  };
}

export async function getAIChats(): Promise<AIChat[]> {
  const result = await invoke<{ chats: AIChat[] }>({ action: 'chat_list' });
  return result.chats;
}

export async function getAIChat(chatId: string): Promise<AIChatDetail> {
  return invoke({ action: 'chat_get', chat_id: chatId });
}

export function getAIChatHistory(chatId:string,before:Pick<AIChatMessage,'id'|'created_at'>):Promise<
  Pick<AIChatDetail,'messages'|'jobs'|'action_requests'> & {has_older:boolean}
> {
  return invoke({action:'chat_get',chat_id:chatId,before:{id:before.id,created_at:before.created_at}});
}


export async function stopAIChatJob(jobId: string): Promise<boolean> {
  const result = await invoke<{ stopped: boolean }>({ action: 'chat_stop', job_id: jobId });
  return result.stopped;
}

export function subscribeJobStream(
  jobId: string,
  onChange: (stream: AIJobStream | null) => void,
  onStatus: (connected: boolean) => void,
): () => void {
  const channel = supabase.channel(`ai-job-stream:${jobId}`)
    .on('postgres_changes', {
      event: '*', schema: 'public', table: 'ai_job_stream', filter: `job_id=eq.${jobId}`,
    }, (payload) => {
      if (payload.eventType === 'DELETE') {
        onChange(null);
        return;
      }
      const row = payload.new as Partial<AIJobStream>;
      if (typeof row.job_id === 'string' && Number.isInteger(row.seq)
        && typeof row.text === 'string' && row.activity && typeof row.activity === 'object'
        && typeof row.updated_at === 'string'
        && ['thinking', 'searching_web', 'tool', 'writing'].includes(row.activity.kind)
        && typeof row.activity.label === 'string'
        && row.activity.label.length <= 300
        && (row.activity.tool === undefined || (typeof row.activity.tool === 'string' && row.activity.tool.length <= 80))) {
        onChange(row as AIJobStream);
      }
    })
    .subscribe((status) => onStatus(status === 'SUBSCRIBED'));
  return () => { void supabase.removeChannel(channel); };
}

export async function deleteAIChat(chatId: string): Promise<void> {
  await invoke({ action: 'chat_delete', chat_id: chatId });
}

export async function renameAIChat(chatId: string, title: string): Promise<string> {
  const result = await invoke<{ title: string }>({ action: 'chat_rename', chat_id: chatId, title });
  return result.title;
}

export async function deleteAITask(jobId: string): Promise<void> {
  await invoke({ action: 'task_delete', job_id: jobId });
}

export async function deleteKnowledgeOrganizeTask(jobId: string): Promise<void> {
  await invoke({ action: 'knowledge_task_delete', job_id: jobId });
}

export async function deleteAllAITasks(): Promise<number> {
  const result = await invoke<{ deleted_count: number }>({ action: 'tasks_delete_all' });
  return result.deleted_count;
}

export async function getAIHistorySettings(): Promise<AIHistorySettings> {
  return invoke({ action: 'history_settings_get' });
}

export async function updateAIHistorySettings(retentionDays: number | null): Promise<AIHistorySettings> {
  return invoke({ action: 'history_settings_update', retention_days: retentionDays });
}

export async function sendAIChatMessage(
  chatId: string | null,
  input: string,
  provider: AIProviderId,
  idempotencyKey: string,
  context: {
    includeBusinessContext: boolean;
    includeProjectContext: boolean;
    modelId: CodexModelId;
    reasoningEffort: CodexReasoningEffort;
  },
): Promise<{ chat_id: string; job: AIJob }> {
  return invoke({
    action: 'chat_send',
    chat_id: chatId,
    input,
    provider,
    idempotency_key: idempotencyKey,
    include_business_context: context.includeBusinessContext,
    include_project_context: context.includeProjectContext,
    model_id: provider === 'codex' ? context.modelId : null,
    reasoning_effort: provider === 'codex' ? context.reasoningEffort : null,
  });
}

export async function getAIBridgeState(): Promise<AIBridgeStatus> {
  return invoke({ action: 'status' });
}

export async function requestAIBridgeControl(deviceId: string, control: AIBridgeControlAction, value?: string | boolean): Promise<void> {
  await invoke({ action: 'bridge_control_request', device_id: deviceId, control, ...(value === undefined ? {} : { value }) });
}

export async function pairAIBridgeDevice(name = 'Mi PC'): Promise<AIBridgePairing> {
  return invoke({ action: 'pair_device', name });
}

export async function revokeAIBridgeDevice(deviceId: string): Promise<void> {
  await invoke({ action: 'revoke_device', device_id: deviceId });
}
