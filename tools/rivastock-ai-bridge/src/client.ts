import { DEFAULT_CODEX_SECURITY, type AIJob, type AIJobContext, type AIProviderId, type AIWorkspaceFile, type CodexSecuritySettings } from './types.ts';
import type { StreamPayload } from './streamReporter.ts';
import { parsePendingWork, type PendingWork } from './workMonitor.ts';
import type { CodexUsage } from '../windows/codex-usage.mjs';

const REQUEST_TIMEOUT_MS = 15_000;
const WORKER_WAIT_TIMEOUT_MS = 65_000;
const CHAT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class BridgeAuthorizationError extends Error {}

export interface AIChatTombstone {
  chat_id: string;
  provider: AIProviderId;
  deleted_at: string;
}

export class BridgeClient {
  constructor(private readonly endpoint: string, private readonly token: string) {}

  async reportCodexUsage(workerId: string, report: CodexUsage): Promise<void> {
    await this.post('worker_codex_usage', { worker_id: workerId, report });
  }

  async heartbeat(workerId: string, state: 'idle' | 'busy', jobId: string | null = null): Promise<CodexSecuritySettings> {
    const response = await this.post<{ security?: unknown }>('worker_heartbeat', { worker_id: workerId, state, job_id: jobId });
    return parseCodexSecurity(response.security);
  }

  async claim(workerId: string): Promise<{ job: AIJob | null; shouldStop: boolean }> {
    const response = await this.post<{ data: AIJob | null; should_stop?: boolean }>('worker_claim', {
      worker_id: workerId,
      supports_update_signal: true,
    });
    return { job: response.data, shouldStop: response.should_stop === true };
  }

  async claimAdditionalTextGeneration(workerId: string): Promise<AIJob | null> {
    const response = await this.post<{ data: AIJob | null }>('worker_claim_text_generation', { worker_id: workerId });
    return response.data;
  }

  async stream(workerId: string, jobId: string, payload: StreamPayload): Promise<{ cancel: boolean }> {
    return this.post('worker_stream', { worker_id: workerId, job_id: jobId, ...payload });
  }

  async pendingWork(workerId: string): Promise<PendingWork> {
    const response = await this.post<{ work: unknown }>('worker_pending_work', { worker_id: workerId });
    return parsePendingWork(response.work);
  }

  async waitForWork(
    workerId: string,
    signal: AbortSignal,
    onWake?: (source: string) => void,
    onHeartbeat?: (security: CodexSecuritySettings) => void,
  ): Promise<PendingWork> {
    const { payload, headers } = await this.postWithHeaders<{ work: unknown }>(
      'worker_wait', { worker_id: workerId, timeout_s: 55 }, WORKER_WAIT_TIMEOUT_MS, signal,
    );
    if ('security' in payload && payload.security) onHeartbeat?.(parseCodexSecurity(payload.security));
    const wakeup = headers.get('X-AI-Bridge-Wakeup');
    if (wakeup === 'notification') onWake?.('PostgreSQL notification');
    else if (wakeup === 'poll') onWake?.('sondeo de respaldo');
    return parsePendingWork(payload.work);
  }

  async recordTiming(
    workerId: string,
    jobId: string,
    phase: 'context_ready_at' | 'first_codex_event_at',
    elapsedMs: number,
  ): Promise<void> {
    await this.post('worker_timing', { worker_id: workerId, job_id: jobId, phase, elapsed_ms: elapsedMs });
  }

  async recordMeasurements(workerId: string, jobId: string, measurements: Record<string, unknown>): Promise<void> {
    await this.post('worker_metrics', { worker_id: workerId, job_id: jobId, measurements });
  }

  async start(workerId: string): Promise<void> {
    await this.post('worker_start', { worker_id: workerId });
  }

  async complete(workerId: string, jobId: string, output: string, sessionId?: string, actionRequestIds: string[] = []): Promise<void> {
    await this.post('worker_complete', {
      worker_id: workerId,
      job_id: jobId,
      output,
      action_request_ids: actionRequestIds,
      ...(sessionId ? { session_id: sessionId } : {}),
    });
  }

  async fail(workerId: string, jobId: string, error: string): Promise<void> {
    await this.post('worker_fail', { worker_id: workerId, job_id: jobId, error });
  }

  async workspaceFiles(workerId: string): Promise<AIWorkspaceFile[]> {
    const response = await this.post<{ files: AIWorkspaceFile[] }>('worker_workspace', { worker_id: workerId });
    if (!Array.isArray(response.files)) throw new Error('El backend devolvió una biblioteca inválida.');
    return response.files;
  }

  async jobContext(workerId: string, jobId: string): Promise<AIJobContext> {
    return this.post('worker_context', { worker_id: workerId, job_id: jobId, internal_agent_protocol: 2 });
  }

  async saveCompaction(workerId:string,jobId:string,token:string,summary:string):Promise<boolean> {
    const result=await this.post<{data:boolean}>('worker_compaction_write',{worker_id:workerId,job_id:jobId,token,summary});
    return result.data===true;
  }

  async chatTombstones(workerId: string): Promise<AIChatTombstone[]> {
    const response = await this.post<{ tombstones: unknown }>('worker_chat_tombstones', { worker_id: workerId });
    if (!Array.isArray(response.tombstones) || response.tombstones.length > 50) {
      throw new Error('El backend devolvió lápidas de chat inválidas.');
    }
    return response.tombstones.map((item) => {
      if (typeof item !== 'object' || item === null || !('chat_id' in item)
        || typeof item.chat_id !== 'string' || !CHAT_ID_PATTERN.test(item.chat_id)
        || !('provider' in item) || typeof item.provider !== 'string' || !isAIProviderId(item.provider)
        || !('deleted_at' in item) || typeof item.deleted_at !== 'string') {
        throw new Error('El backend devolvió una lápida de chat inválida.');
      }
      return { chat_id: item.chat_id, provider: item.provider, deleted_at: item.deleted_at };
    });
  }

  async acknowledgeChatTombstones(workerId: string, chatIds: string[]): Promise<void> {
    if (!chatIds.length || chatIds.length > 50 || !chatIds.every((id) => CHAT_ID_PATTERN.test(id))) {
      throw new Error('Lista de lápidas inválida.');
    }
    await this.post('worker_chat_tombstones_ack', { worker_id: workerId, chat_ids: chatIds });
  }

  private async post<T = unknown>(action: string, fields: Record<string, unknown>): Promise<T> {
    const { payload } = await this.postWithHeaders<T>(action, fields, REQUEST_TIMEOUT_MS);
    return payload;
  }

  private async postWithHeaders<T = unknown>(
    action: string,
    fields: Record<string, unknown>,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<{ payload: T; headers: Headers }> {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const requestSignal = signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal;
    const response = await fetch(this.endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...fields }),
      signal: requestSignal,
    });
    const payload = await response.json().catch(() => null) as { error?: string } | null;
    if (response.status === 401 || response.status === 403
      || (response.status === 400 && /computadora desvinculada/i.test(payload?.error ?? ''))) {
      throw new BridgeAuthorizationError('La computadora requiere volver a vincularse.');
    }
    if (!response.ok) throw new Error(payload?.error ?? `El backend respondió ${response.status}.`);
    if (!payload || typeof payload !== 'object') throw new Error('El backend devolvió una respuesta inválida.');
    return { payload: payload as T, headers: response.headers };
  }
}

export function parseCodexSecurity(value: unknown): CodexSecuritySettings {
  if (typeof value !== 'object' || value === null || !('codex_sandbox' in value)) return DEFAULT_CODEX_SECURITY;
  const mode = value.codex_sandbox;
  if (mode !== 'read-only' && mode !== 'workspace-write' && mode !== 'danger-full-access') return DEFAULT_CODEX_SECURITY;
  return {
    codex_sandbox: mode,
    allow_project_root: mode === 'danger-full-access' && 'allow_project_root' in value && value.allow_project_root === true,
  };
}

export function isAIProviderId(value: string): value is AIProviderId {
  return value === 'mock' || value === 'codex' || value === 'claude';
}
