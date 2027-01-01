import { rpc } from './omnichannel/api';
import type { AIChat } from './aiBridge';
import type { CodexModelId, CodexReasoningEffort } from './aiBridge';

export interface WorkspaceChat extends AIChat {
  pinned: boolean;
  archived: boolean;
  project: string | null;
  agent_id: string | null;
  agent_name: string | null;
}
export interface WorkspaceAgent {
  id: string; name: string; goal: string; status: string; model: CodexModelId;
  effort: CodexReasoningEffort; tools: string[];
}
export async function listWorkspaceChats(options: {
  search?: string; agent?: string | null; project?: string | null; archived?: boolean; offset?: number;
} = {}) {
  return rpc<{chats: WorkspaceChat[]; has_more: boolean; next_offset: number; projects: string[]}>('ai_workspace_chat_list', {
    p_search: options.search ?? '', p_agent: options.agent ?? null, p_project: options.project ?? null,
    p_archived: options.archived ?? false, p_offset: options.offset ?? 0, p_limit: 40,
  });
}
export function organizeWorkspaceChat(chat: WorkspaceChat, patch: Partial<Pick<WorkspaceChat,'pinned'|'archived'|'project'>>) {
  const next = {...chat,...patch};
  return rpc<void>('ai_workspace_chat_organize', {
    p_chat: chat.id, p_pinned: next.pinned, p_archived: next.archived, p_project: next.project,
  });
}
export function listWorkspaceAgents() {
  return rpc<{profiles: WorkspaceAgent[]}>('ai_agent_profile_manage', {p_action:'list'});
}
export function sendNewAgentChat(input: string, key: string, agent: WorkspaceAgent) {
  return rpc<{chat_id: string; job: unknown}>('ai_workspace_send_new', {
    p_key:key, p_input:input, p_profile:agent.id, p_model:agent.model, p_effort:agent.effort,
  });
}
