import { lazyWithRetry } from '../lib/lazyWithRetry';
import { Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { BookOpen, Check, ChevronDown, Copy, Database, Loader2, MessageSquare, PanelRight, RefreshCw, Send, StopCircle, Undo2 } from 'lucide-react';
import {
  deleteAIChat,
  getAIChat,
  getAIChatHistory,

  renameAIChat,
  sendAIChatMessage,
  stopAIChatJob,
  subscribeJobStream,
  type AIBridgeState,
  type AIChat,
  type AIChatJob,
  type AIChatMessage,
  type AIJobStream,
  type AIProviderId,
  type CodexModelId,
  type CodexReasoningEffort,
} from '../lib/aiBridge';
import { listJobSources, type KnowledgeJobSource } from '../lib/knowledge/api';
import { listAIMemoryJobActivity, undoAIMemoryEvent, type AIMemoryJobActivity } from '../lib/aiMemory';
import { pendingAIJobMessage } from '../lib/aiBridgeStatus';
import { useBusinessWriteAccess } from '../hooks/useBusinessWriteAccess';
import { startVisiblePolling } from '../lib/visiblePolling';
import KnowledgeSources from './ai/KnowledgeSources';
import { shouldShowAIChatKnowledgeSources } from '../lib/aiChatSources';
import StreamingAssistantMessage from './ai/StreamingAssistantMessage';
import WorkspaceAssistantResponse from './ai/WorkspaceAssistantResponse';
import AIChatToolCalls from './ai/AIChatToolCalls';
import type { AIChatActionRequest } from '../lib/aiActions';
import { useAuth } from '../AuthContext';
import { rpc } from '../lib/omnichannel/api';
import { submitChatImage } from '../lib/teachingImage';
import { mergeChatItems } from '../lib/aiChatHistory';
import AIWorkspaceChatList from './ai/AIWorkspaceChatList';
import AIChatWelcome from './ai/AIChatWelcome';
import { listWorkspaceAgents, sendNewAgentChat, type WorkspaceAgent, type WorkspaceChat } from '../lib/aiWorkspaceChats';

const ChatAgentBinding = lazyWithRetry('src/components/ai/ChatAgentBinding.tsx', () => import('./ai/ChatAgentBinding'));
const WorkspaceAgentCorrection = lazyWithRetry('src/components/ai/WorkspaceAgentCorrection.tsx', () => import('./ai/WorkspaceAgentCorrection'));
const WorkspaceTrainingDialog = lazyWithRetry('src/components/ai/WorkspaceTrainingDialog.tsx', () => import('./ai/WorkspaceTrainingDialog'));
const AgentTrainingChat = lazyWithRetry('src/components/omnichannel/AgentTrainingChat.tsx', () => import('./omnichannel/AgentTrainingChat'));
const TeachingInputTools = lazyWithRetry('src/components/omnichannel/TeachingInputTools.tsx', () => import('./omnichannel/TeachingInputTools'));
const MobileAIChatConversation = lazyWithRetry('src/components/ai/MobileAIChatConversation.tsx', () => import('./ai/MobileAIChatConversation'));
const AIChatActionProposalCard = lazyWithRetry('src/components/ai/AIChatActionProposalCard.tsx', () => import('./ai/AIChatActionProposalCard'));
const noop = () => undefined;

const PROVIDERS: Array<{ id: AIProviderId; label: string }> = [
  { id: 'codex', label: 'Codex — Mi PC' },
  { id: 'claude', label: 'Claude Code — Mi PC' },
  { id: 'mock', label: 'Mock — prueba de conexión' },
];

const CODEX_MODELS: Array<{ id: CodexModelId; label: string }> = [
  { id: 'gpt-6-luna', label: 'GPT-6 Luna — más eficiente' },
  { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol — tareas complejas' },
  { id: 'gpt-6-astra', label: 'GPT-6 Astra — máxima capacidad' },
];

function providerLabel(provider: AIProviderId): string {
  return PROVIDERS.find((item) => item.id === provider)?.label ?? provider;
}

function formatDate(value: string): string {
  return new Date(value).toLocaleString('es-AR', { dateStyle: 'medium', timeStyle: 'short' });
}

function jobStatusText(job: AIChatJob | undefined, bridgeState: AIBridgeState | null): string | null {
  if (!job) return null;
  if (job.status === 'pending') return pendingAIJobMessage(bridgeState);
  if (job.status === 'processing') return 'El agente está preparando una respuesta…';
  if (job.status === 'failed') return job.error || 'No se pudo generar la respuesta.';
  return null;
}

export default function AIChats({
  initialChatId,
  bridgeState = null,
  onMobileConversationOpenChange = noop,
  onOpenMobileChat = noop,
  onStartMobileChat = noop,
  onBackMobileChat = noop,
  onMobileChatCreated = noop,
  onChatLocationChange = noop,
  onOpenMemory,
}: {
  initialChatId: string | null;
  bridgeState?: AIBridgeState | null;
  onMobileConversationOpenChange?: (open: boolean) => void;
  onOpenMobileChat?: (chatId: string) => void;
  onStartMobileChat?: () => void;
  onBackMobileChat?: () => void;
  onMobileChatCreated?: (chatId: string) => void;
  onChatLocationChange?: (chatId: string) => void;
  onOpenMemory: (memoryId: string) => void;
}) {
  const { canWrite: canWriteBusiness } = useBusinessWriteAccess();
  const { ownerUid } = useAuth();
  const [agents,setAgents] = useState<WorkspaceAgent[]>([]);
  const [newAgentId,setNewAgentId] = useState('');
  const [listRevision,setListRevision] = useState(0);
  const [showContext,setShowContext] = useState(false);
  const [trainingOpen,setTrainingOpen] = useState(false);
  const [attentionCorrection,setAttentionCorrection] = useState<{chatId:string;text:string}|null>(null);
  const [correction,setCorrection] = useState<{chatId:string;response:string;attentionOnly?:boolean}|null>(null);
  const [agentBinding,setAgentBinding] = useState<{chatId:string;id:string|null}|null>(null);
  const [bindingVersion,setBindingVersion] = useState(0);
  const [mobileConversationOpen, setMobileConversationOpen] = useState(Boolean(initialChatId));
  const [isMobileViewport, setIsMobileViewport] = useState(() => window.innerWidth < 1024);
  const [selectedChatId, setSelectedChatId] = useState<string | null>(initialChatId === 'new' ? null : initialChatId);
  const [selectedChat, setSelectedChat] = useState<AIChat | null>(null);
  const [messages, setMessages] = useState<AIChatMessage[]>([]);
  const [jobs, setJobs] = useState<AIChatJob[]>([]);
  const [stream, setStream] = useState<AIJobStream | null>(null);
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
  const [showNewText, setShowNewText] = useState(false);
  const [jobSources, setJobSources] = useState<Record<string, KnowledgeJobSource[]>>({});
  const [jobMemoryActivity, setJobMemoryActivity] = useState<Record<string, AIMemoryJobActivity>>({});
  const [actionRequests, setActionRequests] = useState<Record<string, AIChatActionRequest>>({});
  const [chatRefreshKey, setChatRefreshKey] = useState(0);
  const [provider, setProvider] = useState<AIProviderId>('codex');
  const [modelId, setModelId] = useState<CodexModelId>('gpt-6-luna');
  const [reasoningEffort, setReasoningEffort] = useState<CodexReasoningEffort>('xhigh');
  const [includeBusinessContext, setIncludeBusinessContext] = useState(false);
  const [includeProjectContext, setIncludeProjectContext] = useState(false);
  const [draft, setDraft] = useState('');
  const [chatImage,setChatImage]=useState<File|null>(null);
  const [chatImagePreview,setChatImagePreview]=useState('');
  useEffect(()=>{
    if(!chatImage){setChatImagePreview('');return;}
    const url=URL.createObjectURL(chatImage);setChatImagePreview(url);
    return ()=>URL.revokeObjectURL(url);
  },[chatImage]);
  useEffect(()=>{setChatImage(null);},[selectedChatId]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [hasOlder,setHasOlder]=useState(false);
  const [loadingOlder,setLoadingOlder]=useState(false);
  const loadedChatRef=useRef<string|null>(null);
  const selectedChatRef=useRef(selectedChatId);
  selectedChatRef.current=selectedChatId;
  const historyTouchedRef=useRef(false);
  const [sending, setSending] = useState(false);
  const [deletingChatId, setDeletingChatId] = useState<string | null>(null);
  const [undoingMemoryEventId, setUndoingMemoryEventId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const submissionRef = useRef<{ signature: string; key: string } | null>(null);
  const loadedContextRef = useRef<{ chatId: string; jobId: string } | null>(null);
  const loadChatRef = useRef<(() => Promise<void>) | null>(null);
  const messagesScrollerRef = useRef<HTMLDivElement>(null);
  const draftKey = ownerUid ? `rivastock:ai-draft:${ownerUid}:${selectedChatId ?? 'new'}` : null;
  useEffect(() => {
    let live=true;
    void listWorkspaceAgents().then(r=>{if(live)setAgents(r.profiles.filter(a=>a.status==='active'));})
      .catch(()=>undefined);
    return ()=>{live=false;};
  }, []);
  useEffect(()=>{
    if(!selectedChatId)return;
    let live=true;
    void rpc<string|null>('ai_chat_agent_manage',{p_chat:selectedChatId}).then(id=>{if(live)setAgentBinding({chatId:selectedChatId,id});})
      .catch(()=>{if(live)setAgentBinding(null);});
    return ()=>{live=false;};
  },[selectedChatId,bindingVersion]);
  useEffect(() => {
    try {setDraft(draftKey ? localStorage.getItem(draftKey) ?? '' : '');} catch {setDraft('');}
  }, [draftKey]);
  const updateDraft = (value:string) => {
    setDraft(value);
    try {if(draftKey) {if(value) localStorage.setItem(draftKey,value); else localStorage.removeItem(draftKey);}} catch { /* storage may be unavailable */ }
  };

  const refreshChats = () => setListRevision(n=>n+1);

  useEffect(() => {
    if (!isMobileViewport) {
      setSelectedChatId(initialChatId && initialChatId !== 'new' ? initialChatId : null);
      return;
    }
    if (initialChatId === 'new') {
      setSelectedChatId(null);
      setMobileConversationOpen(true);
      return;
    }
    if (initialChatId) {
      setSelectedChatId(initialChatId);
      setMobileConversationOpen(true);
      return;
    }
    setSelectedChatId(null);
    setMobileConversationOpen(false);
  }, [initialChatId, isMobileViewport]);

  useEffect(() => {
    onMobileConversationOpenChange(isMobileViewport && mobileConversationOpen);
  }, [isMobileViewport, mobileConversationOpen, onMobileConversationOpenChange]);

  useEffect(() => {
    const update = () => setIsMobileViewport(window.innerWidth < 1024);
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  const hasPendingJob = jobs.some((job) => job.status === 'pending' || job.status === 'processing');
  const latestCompletedJob = jobs.filter((job) => job.status === 'completed').at(-1);
  const latestJobMemoryActivity = latestCompletedJob ? jobMemoryActivity[latestCompletedJob.id] : undefined;
  const latestMemoryChangeCount = latestJobMemoryActivity?.changes.length ?? 0;
  const activeJob = [...jobs].reverse().find((job) => job.status === 'pending' || job.status === 'processing');
  useEffect(()=>{
    loadedChatRef.current=null;historyTouchedRef.current=false;setHasOlder(false);setLoadingOlder(false);
    setMessages([]);setJobs([]);setJobSources({});setJobMemoryActivity({});setActionRequests({});
  },[selectedChatId]);
  const loadOlder=async()=>{
    const first=messages[0];
    if(!selectedChatId||!first||loadingOlder||!hasOlder)return;
    const chatId=selectedChatId;
    setLoadingOlder(true);setError('');
    try {
      const page=await getAIChatHistory(chatId,first);
      if(selectedChatRef.current!==chatId)return;
      historyTouchedRef.current=true;
      setMessages(current=>mergeChatItems(page.messages,current));
      setJobs(current=>mergeChatItems(page.jobs,current));
      setActionRequests(current=>({...current,...Object.fromEntries((page.action_requests??[]).map(r=>[r.id,r]))}));
      setHasOlder(page.has_older);
      const ids=page.jobs.filter(j=>j.status==='completed').map(j=>j.id);
      const [sources,activity]=await Promise.all([listJobSources(ids).catch(()=>({})),listAIMemoryJobActivity(ids).catch(()=>({}))]);
      if(selectedChatRef.current===chatId){setJobSources(current=>({...sources,...current}));setJobMemoryActivity(current=>({...activity,...current}));}
    } catch(e){if(selectedChatRef.current===chatId)setError(e instanceof Error?e.message:'No se pudieron cargar mensajes anteriores.');}
    finally{if(selectedChatRef.current===chatId)setLoadingOlder(false);}
  };
  useEffect(() => {
    if (!selectedChatId) {
      setSelectedChat(null);
      setMessages([]);
      setJobs([]);
      setStream(null);
      setJobSources({});
      setJobMemoryActivity({});
      setActionRequests({});
      setLoadingMessages(false);
      return;
    }

    let mounted = true;
    let requestInFlight = false;
    let refreshRequested = false;
    const load = async (): Promise<void> => {
      if (!mounted) return;
      if (requestInFlight) {
        refreshRequested = true;
        return;
      }
      requestInFlight = true;
      try {
        const detail = await getAIChat(selectedChatId);
        if (!mounted) return;
        setSelectedChat(detail.chat);
        const same=loadedChatRef.current===selectedChatId;
        loadedChatRef.current=selectedChatId;
        setMessages(current=>same?mergeChatItems(current,detail.messages):detail.messages);
        setJobs(current=>same?mergeChatItems(current,detail.jobs):detail.jobs);
        if(!historyTouchedRef.current)setHasOlder(detail.has_older===true);
        setStream(detail.stream ?? null);
        const latestContextJob = detail.jobs.at(-1);
        if (isMobileViewport && latestContextJob && (loadedContextRef.current?.chatId !== selectedChatId
          || loadedContextRef.current.jobId !== latestContextJob.id)) {
          setIncludeBusinessContext(latestContextJob.include_business_context === true);
          setIncludeProjectContext(latestContextJob.include_project_context === true);
          loadedContextRef.current = { chatId: selectedChatId, jobId: latestContextJob.id };
        }
        const completedJobIds = detail.jobs.filter((job) => job.status === 'completed').map((job) => job.id);
        const [nextSources, nextMemoryActivity] = await Promise.all([
          listJobSources(completedJobIds).catch(() => ({})),
          listAIMemoryJobActivity(completedJobIds).catch(() => ({})),
        ]);
        if (!mounted) return;
        setJobSources(current=>same?{...current,...nextSources}:nextSources);
        setJobMemoryActivity(current=>same?{...current,...nextMemoryActivity}:nextMemoryActivity);
        const nextActions=Object.fromEntries((detail.action_requests ?? []).map((request) => [request.id, request]));
        setActionRequests(current=>same?{...current,...nextActions}:nextActions);
        setError('');
      } catch (err) {
        if (mounted) setError(err instanceof Error ? err.message : 'No se pudo cargar este chat.');
      } finally {
        requestInFlight = false;
        if (mounted) setLoadingMessages(false);
        if (mounted && refreshRequested) {
          refreshRequested = false;
          await load();
        }
      }
    };
    loadChatRef.current = load;
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    setLoadingMessages(true);
    if (document.visibilityState === 'visible') void load();
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      mounted = false;
      if (loadChatRef.current === load) loadChatRef.current = null;
      window.removeEventListener('focus', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [selectedChatId, chatRefreshKey, isMobileViewport]);

  useEffect(() => {
    if (!activeJob || !selectedChatId) {
      setStream(null);
      return;
    }

    let connected = false;
    let fallbackStarted = false;
    let stopPolling: (() => void) | null = null;
    const startFallback = () => {
      if (connected || fallbackStarted) return;
      fallbackStarted = true;
      stopPolling = startVisiblePolling(() => loadChatRef.current?.(), 1_000, { active: true });
    };
    const fallbackTimer = window.setTimeout(startFallback, 3_000);
    const unsubscribe = subscribeJobStream(activeJob.id, (nextStream) => {
      setStream(nextStream);
      if (nextStream === null) void loadChatRef.current?.();
    }, (isConnected) => {
      connected = isConnected;
      if (isConnected) {
        window.clearTimeout(fallbackTimer);
        stopPolling?.();
        stopPolling = null;
      } else if (fallbackStarted) startFallback();
    });
    return () => {
      window.clearTimeout(fallbackTimer);
      stopPolling?.();
      unsubscribe();
    };
  }, [activeJob?.id, selectedChatId]);

  useEffect(() => {
    const element = messagesScrollerRef.current;
    if (!element) return;
    const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 100;
    if (nearBottom) {
      element.scrollTop = element.scrollHeight;
      setShowNewText(false);
    } else if (stream?.text || messages.length) {
      setShowNewText(true);
    }
  }, [messages.length, stream?.seq, stream?.text]);

  useEffect(() => {
    if (!selectedChatId || loadingMessages || hasPendingJob || !latestCompletedJob || latestMemoryChangeCount > 0) return;
    if (Date.now() - Date.parse(latestCompletedJob.created_at) > 10 * 60_000) return;

    let mounted = true;
    const deadline = Date.now() + 60_000;
    const poll = async (): Promise<boolean> => {
      if (!mounted) return false;
      const activity = await listAIMemoryJobActivity([latestCompletedJob.id]).catch(() => ({}));
      if (!mounted) return false;
      const next = activity[latestCompletedJob.id];
      if (next && (next.changes.length > 0 || next.used.length > 0)) {
        setJobMemoryActivity((current) => {
          const existing = current[latestCompletedJob.id];
          if (next.changes.length === 0 && existing?.used.length) return current;
          return {
            ...current,
            [latestCompletedJob.id]: {
              used: next.used.length > 0 ? next.used : existing?.used ?? [],
              changes: next.changes.length > 0 ? next.changes : existing?.changes ?? [],
            },
          };
        });
        if (next.changes.length > 0) return false;
      }
      return Date.now() < deadline;
    };
    const stopPolling = startVisiblePolling(poll, 3_000, { active: true });
    return () => {
      mounted = false;
      stopPolling();
    };
  }, [selectedChatId, loadingMessages, hasPendingJob, latestCompletedJob?.id, latestCompletedJob?.created_at, latestMemoryChangeCount]);

  useEffect(() => {
    if (!selectedChat) return;
    setProvider(selectedChat.provider);
    if (selectedChat.model_id) setModelId(selectedChat.model_id);
    if (selectedChat.reasoning_effort) setReasoningEffort(selectedChat.reasoning_effort);
  }, [selectedChat?.id]);

  const startNewChat = () => {
    if (!canWriteBusiness) return;
    if (isMobileViewport) onStartMobileChat(); else onChatLocationChange('new');
    setMobileConversationOpen(true);
    submissionRef.current = null;
    setSelectedChatId(null);
    setSelectedChat(null);
    setMessages([]);
    setJobs([]);
    setJobSources({});
    setJobMemoryActivity({});
    setDraft('');
    loadedContextRef.current = null;
    setProvider('codex');
    setModelId('gpt-6-luna');
    setReasoningEffort('xhigh');
    setNewAgentId('');
    setIncludeBusinessContext(false);
    setIncludeProjectContext(false);
    setError('');
  };

  const removeChat = async (chat: AIChat) => {
    if (!canWriteBusiness || chat.has_pending_job || (chat.id === selectedChatId && hasPendingJob)) return;
    if (!window.confirm('Se borran los mensajes y las fuentes de este chat. No se puede deshacer.')) return;
    setDeletingChatId(chat.id);
    setError('');
    try {
      await deleteAIChat(chat.id);
      await refreshChats();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar el chat.');
    } finally {
      setDeletingChatId(null);
    }
  };

  const undoMemoryChange = async (eventId: string) => {
    if (!canWriteBusiness) return;
    setUndoingMemoryEventId(eventId);
    setError('');
    try {
      await undoAIMemoryEvent(eventId);
      setChatRefreshKey((current) => current + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo deshacer el cambio de memoria.');
    } finally {
      setUndoingMemoryEventId(null);
    }
  };

  const send = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canWriteBusiness || !draft.trim() || sending || hasPendingJob) return;
    const requestText = draft;
    const signature = JSON.stringify([
      selectedChatId, requestText, provider, modelId, reasoningEffort,
      includeBusinessContext, includeProjectContext, newAgentId,chatImage?.name,chatImage?.size,chatImage?.lastModified,
    ]);
    const idempotencyKey = submissionRef.current?.signature === signature
      ? submissionRef.current.key : crypto.randomUUID();
    submissionRef.current = { signature, key: idempotencyKey };
    setSending(true);
    setError('');
    try {
      const agent = !selectedChatId ? agents.find(a=>a.id===newAgentId) : undefined;
      if(chatImage && (agent || (selectedChatId && (agentBinding?.chatId!==selectedChatId || agentBinding.id))))
        throw new Error('Los chats de agentes restringidos no admiten imágenes.');
      if(chatImage && requestText.length>7979) throw new Error('Acortá el mensaje para adjuntar la imagen.');
      const result = chatImage ? await submitChatImage<{chat_id:string;job:unknown}>(chatImage,{
        chatId:selectedChatId,key:idempotencyKey,provider,text:'[Imagen adjunta]\n'+requestText,
        business:provider!=='mock'&&includeBusinessContext,project:provider!=='mock'&&includeProjectContext,
        model:provider==='codex'?modelId:null,effort:provider==='codex'?reasoningEffort:null,
      }) : agent ? await sendNewAgentChat(requestText,idempotencyKey,agent) : await sendAIChatMessage(selectedChatId, requestText, provider, idempotencyKey, {
        includeBusinessContext: provider !== 'mock' && includeBusinessContext,
        includeProjectContext: provider !== 'mock' && includeProjectContext,
        modelId,
        reasoningEffort,
      });
      submissionRef.current = null;
      setChatImage(null);
      updateDraft('');
      setListRevision(n=>n+1);
      setSelectedChatId(result.chat_id);
      setChatRefreshKey((current) => current + 1);
      if (!isMobileViewport) {onChatLocationChange(result.chat_id); await refreshChats();}
      else onMobileChatCreated(result.chat_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo enviar el mensaje.');
    } finally {
      setSending(false);
    }
  };

  const stopActiveChatJob = async () => {
    if (!activeJob) return;
    setError('');
    try {
      const stopped = await stopAIChatJob(activeJob.id);
      if (!stopped) throw new Error('La respuesta ya terminó o no se pudo detener.');
      setChatRefreshKey((current) => current + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo detener la respuesta.');
    }
  };

  const regenerateLastResponse = async () => {
    if (!canWriteBusiness || !selectedChatId || sending || hasPendingJob) return;
    const lastUserMessage = [...messages].reverse().find((message) => message.role === 'user');
    if (!lastUserMessage) return;
    if(lastUserMessage.content.startsWith('[Imagen adjunta]')){
      setError('Para repetir el análisis, adjuntá nuevamente la imagen original.');
      return;
    }
    setSending(true);
    setError('');
    try {
      const result = await sendAIChatMessage(selectedChatId, lastUserMessage.content, provider, crypto.randomUUID(), {
        includeBusinessContext: provider !== 'mock' && includeBusinessContext,
        includeProjectContext: provider !== 'mock' && includeProjectContext,
        modelId,
        reasoningEffort,
      });
      setSelectedChatId(result.chat_id);
      setChatRefreshKey((current) => current + 1);
      if (!isMobileViewport) await refreshChats();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo regenerar la respuesta.');
    } finally {
      setSending(false);
    }
  };

  const copyAssistantMessage = async (message: AIChatMessage) => {
    setError('');
    try {
      await navigator.clipboard.writeText(message.content);
      setCopiedMessageId(message.id);
      window.setTimeout(() => setCopiedMessageId((current) => current === message.id ? null : current), 1_600);
    } catch {
      setError('No se pudo copiar la respuesta.');
    }
  };

  const currentChat = selectedChat?.id === selectedChatId ? selectedChat : null;
  const renameCurrentChat = async (title: string) => {
    if (!canWriteBusiness || !currentChat) throw new Error('No se puede renombrar este chat.');
    const normalizedTitle = await renameAIChat(currentChat.id, title);
    setSelectedChat((chat) => chat?.id === currentChat.id ? { ...chat, title: normalizedTitle } : chat);
    refreshChats();
  };
  const deleteCurrentChat = async () => {
    if (!canWriteBusiness || !currentChat || hasPendingJob) throw new Error('Esperá a que termine la respuesta antes de borrar el chat.');
    setDeletingChatId(currentChat.id);
    setError('');
    try {
      await deleteAIChat(currentChat.id);
      await refreshChats();
      onBackMobileChat();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'No se pudo eliminar el chat.';
      setError(message);
      throw new Error(message);
    } finally {
      setDeletingChatId(null);
    }
  };
  const openWorkspaceChat = (id:string) => {
    setSelectedChatId(id);setMobileConversationOpen(true);
    if(isMobileViewport) onOpenMobileChat(id); else onChatLocationChange(id);
  };
  const deleteWorkspaceChat = async (chat:WorkspaceChat) => {
    if(!canWriteBusiness || chat.has_pending_job || !window.confirm('Se borran los mensajes y las fuentes de este chat. No se puede deshacer.'))return;
    try {await deleteAIChat(chat.id);setListRevision(n=>n+1);
      if(selectedChatId===chat.id)startNewChat();
    } catch(e){setError(e instanceof Error?e.message:'No se pudo eliminar el chat.');}
  };
  const chooseNewAgent = (id:string) => {
    setNewAgentId(id);
    const agent=agents.find(a=>a.id===id);
    if(agent){setProvider('codex');setModelId(agent.model);setReasoningEffort(agent.effort);}
  };
  const agentPicker = !selectedChatId && <label className="block space-y-1 text-sm">
    <span className="font-semibold">Agente para este chat</span>
    <select className="min-h-10 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-raised)] px-3 text-[var(--ink)]"
      value={newAgentId} onChange={e=>chooseNewAgent(e.target.value)} disabled={!canWriteBusiness}>
      <option value="">Chat general</option>{agents.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}
    </select>
  </label>;
  const composerTools = canWriteBusiness && <details className="text-xs text-[var(--ink-muted)]">
    <summary className="cursor-pointer font-semibold">Adjuntar o dictar</summary>
    <div className="mt-2"><Suspense fallback={<p role="status">Cargando herramientas.</p>}>
      <TeachingInputTools workspace disabled={sending||hasPendingJob||provider==='mock'||Boolean(newAgentId)||Boolean(selectedChatId&&(agentBinding?.chatId!==selectedChatId||agentBinding.id))}
        onImage={file=>{setChatImage(file);if(!draft.trim())updateDraft('Analizá la imagen adjunta.');}} onApply={text=>{
        const combined=[draft.trim(),text].filter(Boolean).join('\n');
        if(combined.length>8000)return false;
        updateDraft(combined);return true;
      }}/>
    </Suspense></div>
    {chatImagePreview&&<div className="mt-2 flex items-center gap-3">
      <img src={chatImagePreview} alt="Imagen adjunta" className="max-h-28 max-w-40 rounded-lg object-contain"/>
      <button type="button" className="rounded-lg border border-[var(--line)] px-3 py-2" onClick={()=>setChatImage(null)}>Quitar imagen</button>
    </div>}
  </details>;
  const attentionPanel=attentionCorrection&&attentionCorrection.chatId===selectedChatId&&canWriteBusiness
    ? <section className="space-y-2 p-3" aria-label="Entrenamiento de Atención desde este chat">
      <div className="flex items-center justify-between gap-2"><p className="text-sm font-bold">Entrenamiento de Atención</p>
        <button type="button" className="rounded-lg border border-[var(--line)] px-3 py-2 text-xs font-semibold" onClick={()=>setAttentionCorrection(null)}>Cerrar</button></div>
      <Suspense fallback={<p role="status">Cargando entrenamiento.</p>}>
        <AgentTrainingChat key={attentionCorrection.chatId} initialMessage={attentionCorrection.text}/>
      </Suspense>
    </section>:null;

  return (
    <section className="space-y-3">
      {correction && <Suspense fallback={<p role="status">Cargando corrección.</p>}>
        <WorkspaceAgentCorrection chatId={correction.chatId} response={correction.response} attentionOnly={correction.attentionOnly} onClose={()=>setCorrection(null)}
          onTeachAttention={text=>{setAttentionCorrection({chatId:correction.chatId,text});setCorrection(null);}}
          onDiscuss={text=>{const combined=[draft.trim(),text].filter(Boolean).join('\n');if(combined.length>8000){setError('El borrador supera los 8000 caracteres.');setCorrection(null);return;}updateDraft(combined);setCorrection(null);}} onSaved={()=>{
            setBindingVersion(n=>n+1);void listWorkspaceAgents().then(r=>setAgents(r.profiles.filter(a=>a.status==='active'))).catch(()=>undefined);
          }}/>
      </Suspense>}
      {trainingOpen && <Suspense fallback={<p role="status">Cargando entrenamiento.</p>}>
        <WorkspaceTrainingDialog onClose={()=>setTrainingOpen(false)}/>
      </Suspense>}
      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-200">{error}</p>}

      {isMobileViewport && !mobileConversationOpen && <Suspense fallback={<div role="status" className="min-h-64 animate-pulse bg-[var(--surface-muted)]"/>}>
        <AIWorkspaceChatList mobile selectedId={selectedChatId} agents={agents} canWrite={canWriteBusiness}
          revision={listRevision} onOpen={openWorkspaceChat} onNew={startNewChat} onDelete={chat=>void deleteWorkspaceChat(chat)}/>
      </Suspense>}

      {isMobileViewport && mobileConversationOpen && <Suspense fallback={<div role="status" className="fixed inset-0 z-[60] flex items-center justify-center bg-[var(--surface)] text-sm text-[var(--ink-muted)] lg:hidden"><Loader2 size={16} className="mr-2 animate-spin"/>Cargando conversación…</div>}>
        <MobileAIChatConversation
          chat={currentChat ?? null}
          provider={provider}
          bridgeState={bridgeState}
          messages={messages}
          jobs={jobs}
          stream={stream}
          jobSources={jobSources}
          jobMemoryActivity={jobMemoryActivity}
          actionRequests={actionRequests}
          onActionChange={() => void loadChatRef.current?.()}
          loading={loadingMessages}
          sending={sending}
          hasPendingJob={hasPendingJob}
          onStop={() => void stopActiveChatJob()}
          onRegenerate={() => void regenerateLastResponse()}
          canWrite={canWriteBusiness}
          error={error}
          draft={draft}
          modelId={modelId}
          reasoningEffort={reasoningEffort}
          includeBusinessContext={includeBusinessContext}
          includeProjectContext={includeProjectContext}
          onDraftChange={updateDraft}
          agentPicker={agentPicker}
          composerTools={composerTools}
          hasOlder={hasOlder} loadingOlder={loadingOlder} onLoadOlder={loadOlder}
          onTrainAttention={()=>setTrainingOpen(true)}
          onCorrectAttention={canWriteBusiness && selectedChatId ? response=>setCorrection({chatId:selectedChatId,response,attentionOnly:true}):undefined}
          trainingPanel={attentionPanel}
          onCorrectAgent={canWriteBusiness && selectedChatId && agentBinding?.chatId===selectedChatId && agentBinding.id
            ? response=>setCorrection({chatId:selectedChatId,response}):undefined}
          onSend={(event) => void send(event)}
          onBack={onBackMobileChat}
          onRename={renameCurrentChat}
          onDelete={deleteCurrentChat}
          onOpenMemory={onOpenMemory}
          onUndoMemory={(eventId) => void undoMemoryChange(eventId)}
          onModelChange={setModelId}
          onReasoningChange={setReasoningEffort}
          onBusinessContextChange={setIncludeBusinessContext}
          onProjectContextChange={setIncludeProjectContext}
        />
      </Suspense>}

      {!isMobileViewport && <div className="ai-chat-refresh relative hidden min-h-[40rem] overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface)] shadow-sm lg:grid lg:h-[calc(100dvh-16rem)] lg:min-h-[34rem] lg:grid-cols-[17rem_minmax(0,1fr)]">
        <AIWorkspaceChatList selectedId={selectedChatId} agents={agents} canWrite={canWriteBusiness}
          revision={listRevision} onOpen={openWorkspaceChat} onNew={startNewChat} onDelete={chat=>void deleteWorkspaceChat(chat)}/>

        <div className="ai-chat-refresh-main flex min-h-[34rem] min-w-0 flex-col lg:min-h-0">
          <header className="ai-chat-refresh-header flex items-center gap-3 border-b border-[var(--line)] px-4 py-3 md:px-5">
            <span className="rounded-xl bg-[var(--brand-soft)] p-2 text-[var(--brand)]"><MessageSquare size={18}/></span>
            <div className="min-w-0 flex-1"><h3 className="truncate font-bold">{currentChat?.title ?? 'Nuevo chat'}</h3><button type="button" className="ai-chat-session-pill" onClick={()=>setShowContext(true)}>{currentChat ? providerLabel(currentChat.provider) : agents.find(a=>a.id===newAgentId)?.name ?? 'Chat general'} <ChevronDown size={13}/></button></div>
            {canWriteBusiness && <button type="button" onClick={()=>setTrainingOpen(true)} className="rounded-lg border border-[var(--line)] px-3 py-2 text-xs font-semibold">Entrenar Atención</button>}
            <button type="button" aria-label="Mostrar contexto y configuración" aria-expanded={showContext} onClick={()=>setShowContext(v=>!v)} className="rounded-lg border border-[var(--line)] p-2 text-[var(--ink-muted)]"><PanelRight size={18}/></button>
          </header>

          {currentChat?.provider === 'codex' && canWriteBusiness && <Suspense fallback={null}><ChatAgentBinding key={currentChat.id+':'+bindingVersion} chatId={currentChat.id} disabled={hasPendingJob || sending}/></Suspense>}



          {bridgeState === 'offline' && <p role="status" className="border-b border-[var(--line)] bg-[var(--surface-muted)] px-4 py-2 text-sm text-[var(--ink-muted)]">Tu PC no está conectada. La respuesta empieza cuando se conecte. <a href="/ia?view=connection" className="font-semibold underline underline-offset-2">Ver conexión</a></p>}
          <div ref={messagesScrollerRef} onScroll={(event) => {
            const element = event.currentTarget;
            const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 100;
            if (nearBottom) setShowNewText(false);
          }} className="relative min-h-0 flex-1 space-y-4 overflow-y-auto p-4 md:p-5" aria-live="polite">
            {loadingMessages && !messages.length && <p className="flex items-center justify-center gap-2 py-12 text-sm text-[var(--ink-muted)]"><Loader2 size={16} className="animate-spin"/>Cargando historial…</p>}
            {!messages.length && !loadingMessages && <AIChatWelcome canWrite={canWriteBusiness} onSuggest={text => updateDraft(draft.trim() ? `${draft}\n${text}` : text)}/>}
            {hasOlder && <button type="button" disabled={loadingOlder} className="mx-auto block rounded-lg border border-[var(--line)] px-3 py-2 text-sm font-semibold" onClick={async()=>{
              const el=messagesScrollerRef.current;const height=el?.scrollHeight??0;const top=el?.scrollTop??0;
              await loadOlder();window.requestAnimationFrame(()=>{if(el)el.scrollTop=top+el.scrollHeight-height;});
            }}>{loadingOlder?'Cargando.':'Cargar mensajes anteriores'}</button>}
            {messages.map((message, index) => {
              const job = jobs.find((item) => item.id === message.job_id);
              const status = message.role === 'user' ? jobStatusText(job, bridgeState) : null;
              const memoryActivity = message.role === 'assistant' ? jobMemoryActivity[message.job_id] : undefined;
              const sources = jobSources[message.job_id] ?? [];
              const showSources = shouldShowAIChatKnowledgeSources(job?.provider, job?.tool_calls);
              const lastAssistantIndex = messages.map((item) => item.role).lastIndexOf('assistant');
              return <article key={message.id} className={`max-w-[92%] rounded-2xl px-4 py-3 text-sm leading-6 ${message.role === 'user' ? 'ml-auto bg-[var(--action-bg)] text-[var(--action-ink)]' : 'mr-auto border border-[var(--line)] bg-[var(--surface-muted)] text-[var(--ink)]'}`}><p className="mb-1 text-[11px] font-bold opacity-70">{message.role === 'user' ? 'Vos' : 'Agente'} · {formatDate(message.created_at)}</p>{message.role === 'user' ? <p className="whitespace-pre-wrap break-words">{message.content}</p> : <WorkspaceAssistantResponse content={message.content} messageId={message.id} chatId={agentBinding?.chatId===selectedChatId && agentBinding?.id ? selectedChatId??undefined : undefined} canWrite={canWriteBusiness}/>}{status && <p role={job?.status === 'failed' ? 'alert' : 'status'} className={`mt-2 text-xs ${job?.status === 'failed' ? 'text-rose-700 dark:text-rose-300' : 'opacity-70'}`}>{job?.status === 'pending' || job?.status === 'processing' ? <Loader2 size={13} className="mr-1 inline animate-spin"/> : null}{status}</p>}{message.role === 'assistant' && <>
                <div className="mt-3 flex items-center gap-2">{canWriteBusiness && selectedChatId && agentBinding?.chatId===selectedChatId && agentBinding.id && <button type="button" onClick={()=>setCorrection({chatId:selectedChatId,response:message.content})} className="rounded-lg border border-[var(--line)] px-2 py-1 text-xs font-semibold">Corregir agente</button>}{canWriteBusiness && selectedChatId && <button type="button" onClick={()=>setCorrection({chatId:selectedChatId,response:message.content,attentionOnly:true})} className="rounded-lg border border-[var(--line)] px-2 py-1 text-xs font-semibold">Corregir para Atención</button>}<button type="button" onClick={() => void copyAssistantMessage(message)} aria-label={copiedMessageId === message.id ? 'Respuesta copiada' : 'Copiar respuesta'} className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-[var(--line)] px-2 text-xs font-semibold text-[var(--ink-muted)] hover:bg-[var(--surface)]">{copiedMessageId === message.id ? <Check size={13}/> : <Copy size={13}/>} {copiedMessageId === message.id ? 'Copiado' : 'Copiar'}</button>{index === lastAssistantIndex && <button type="button" onClick={() => void regenerateLastResponse()} disabled={!canWriteBusiness || sending || hasPendingJob} className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-[var(--line)] px-2 text-xs font-semibold text-[var(--ink-muted)] hover:bg-[var(--surface)] disabled:opacity-50"><RefreshCw size={13}/>Regenerar</button>}</div>
                {message.role === 'assistant' && <AIChatToolCalls calls={job?.tool_calls ?? []}/>}
                {message.role === 'assistant' && message.action_request_ids?.map((requestId) => <Suspense key={requestId} fallback={null}><AIChatActionProposalCard
                  request={actionRequests[requestId]}
                  requestId={requestId}
                  onChanged={() => void loadChatRef.current?.()}
                /></Suspense>)}
                {showSources && sources.length > 0 && <details className="mt-3 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--ink-muted)]"><summary className="cursor-pointer select-none font-semibold">Fuentes ({sources.length})</summary><KnowledgeSources sources={sources}/></details>}
                {memoryActivity?.changes.map((change) => <div key={change.id} className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-violet-200 bg-violet-50 px-3 py-2 text-xs text-violet-950 dark:border-violet-900 dark:bg-violet-950/40 dark:text-violet-100"><span className="min-w-0 flex-1">Memoria actualizada: «{change.content}»</span>{change.canUndo && <button type="button" onClick={() => void undoMemoryChange(change.id)} disabled={!canWriteBusiness || undoingMemoryEventId !== null} className="inline-flex items-center gap-1 rounded-md border border-current px-2 py-1 font-semibold disabled:opacity-50"><Undo2 size={12}/>{undoingMemoryEventId === change.id ? 'Deshaciendo…' : 'Deshacer'}</button>}<button type="button" onClick={() => onOpenMemory(change.memoryId)} className="rounded-md px-2 py-1 font-semibold underline underline-offset-2">Ver</button></div>)}
              {memoryActivity?.used.length ? <details className="mt-3 rounded-lg border border-[var(--line)] bg-[var(--brand-soft)] px-3 py-2 text-xs text-[var(--ink-subtle)]"><summary className="cursor-pointer select-none font-bold">Recordé {memoryActivity.used.length} {memoryActivity.used.length === 1 ? 'dato' : 'datos'}</summary><div className="mt-2 flex flex-wrap gap-x-2 gap-y-1">{memoryActivity.used.map((memory, index) => <button key={memory.id} type="button" onClick={() => onOpenMemory(memory.id)} className="inline underline underline-offset-2">{`M${index + 1}`}{memory.content ? ` · ${memory.content}` : ''}</button>)}</div></details> : null}
              </>}</article>;
            })}
            {hasPendingJob && <div className="mr-auto max-w-[92%] rounded-2xl border border-[var(--line)] bg-[var(--surface-muted)] px-4 py-3"><StreamingAssistantMessage content={stream?.text ?? ''} streaming activity={stream?.activity.label ?? 'Preparando la respuesta…'}/></div>}
            {showNewText && <button type="button" onClick={() => {
              const element = messagesScrollerRef.current;
              if (element) element.scrollTop = element.scrollHeight;
              setShowNewText(false);
            }} className="sticky bottom-2 left-1/2 z-10 mx-auto block rounded-full border border-[var(--line)] bg-[var(--surface)] px-3 py-1.5 text-xs font-semibold text-[var(--brand)] shadow">↓ Nuevo texto</button>}
          </div>

          {attentionPanel}
          <form onSubmit={(event) => void send(event)} className="ai-chat-refresh-composer space-y-3 border-t border-[var(--line)] p-3 md:p-4">
            <div className="ai-chat-compose-box">
            <label className="block"><span className="sr-only">Mensaje</span><textarea aria-label="Mensaje para la IA" value={draft} onChange={(event) => updateDraft(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing){event.preventDefault();event.currentTarget.form?.requestSubmit();}}} disabled={!canWriteBusiness} maxLength={8000} rows={3} placeholder="Escribí tu mensaje…" className="w-full resize-y rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] p-3 text-sm leading-6 text-[var(--ink)] placeholder:text-[var(--ink-muted)] disabled:opacity-60"/><span className="mt-1 block text-right text-[11px] text-[var(--ink-muted)]">{draft.length}/8000</span></label>
            <div className="ai-chat-compose-tools flex flex-wrap items-center justify-between gap-3">{composerTools}<p className="ai-chat-compose-hint text-xs text-[var(--ink-muted)]">Un chat procesa un mensaje por vez.</p>{hasPendingJob ? <button type="button" onClick={() => void stopActiveChatJob()} disabled={!canWriteBusiness} className="inline-flex items-center gap-2 rounded-xl border border-[var(--danger-line)] bg-[var(--danger-surface)] px-4 py-2.5 text-sm font-bold text-[var(--danger-ink)] disabled:opacity-50"><StopCircle size={16}/>Detener</button> : <button type="submit" disabled={!canWriteBusiness || !draft.trim() || sending} className="inline-flex items-center gap-2 rounded-xl bg-[var(--action-bg)] px-4 py-2.5 text-sm font-bold text-[var(--action-ink)] hover:bg-[var(--action-bg-hover)] disabled:cursor-not-allowed disabled:opacity-50">{sending ? <Loader2 size={16} className="animate-spin"/> : <Send size={16}/>}Enviar</button>}</div>
            </div>
          </form>
        </div>

        <aside aria-label="Contexto y configuración" className={`ai-chat-refresh-settings absolute right-0 top-0 z-20 h-full w-72 max-w-full space-y-5 overflow-y-auto border-l border-[var(--line)] bg-[var(--surface)] p-4 shadow-lg ${showContext ? "" : "hidden"}`}>
          <button type="button" onClick={()=>setShowContext(false)} className="text-sm font-semibold text-[var(--brand)]">Cerrar panel</button>
          {agentPicker}
          <section className="space-y-3"><div><h3 className="text-sm font-bold">Sesión</h3><p className="mt-1 text-xs text-[var(--ink-muted)]">La configuración queda fija al crear el chat.</p></div>
            <label className="block space-y-1.5"><span className="text-xs font-semibold">Agente</span><select value={provider} disabled={Boolean(selectedChatId || newAgentId)} onChange={(event) => setProvider(event.target.value as AIProviderId)} className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface-raised)] p-2.5 text-sm text-[var(--ink)] disabled:opacity-70">{PROVIDERS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
            {provider === 'codex' && <>
              <label className="block space-y-1.5"><span className="text-xs font-semibold">Modelo</span><select value={modelId} disabled={Boolean(selectedChatId || newAgentId)} onChange={(event) => setModelId(event.target.value as CodexModelId)} className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface-raised)] p-2.5 text-sm text-[var(--ink)] disabled:opacity-70">{CODEX_MODELS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
              <label className="block space-y-1.5"><span className="text-xs font-semibold">Razonamiento</span><select value={reasoningEffort} disabled={Boolean(selectedChatId || newAgentId)} onChange={(event) => setReasoningEffort(event.target.value as CodexReasoningEffort)} className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface-raised)] p-2.5 text-sm text-[var(--ink)] disabled:opacity-70"><option value="low">Bajo — menor uso</option><option value="medium">Medio — equilibrado</option><option value="high">Alto — más análisis</option><option value="xhigh">Muy alto — tareas exigentes</option></select></label>
            </>}
          </section>

          <fieldset className="space-y-3 border-t border-[var(--line)] pt-4"><legend className="mb-1 flex items-center gap-2 text-sm font-bold"><Database size={15}/>Contexto</legend><p className="text-xs leading-5 text-[var(--ink-muted)]">Se agrega al próximo mensaje.</p>
            <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={includeProjectContext} disabled={provider === 'mock'} onChange={(event) => setIncludeProjectContext(event.target.checked)} className="mt-0.5 accent-[#365fad] disabled:opacity-50"/><span><strong>Proyecto RivaStock</strong><span className="mt-0.5 block text-[var(--ink-muted)]">Documentación y archivos seleccionados.</span></span></label>
            <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={includeBusinessContext} disabled={provider === 'mock'} onChange={(event) => setIncludeBusinessContext(event.target.checked)} className="mt-0.5 accent-[#365fad] disabled:opacity-50"/><span><strong>Catálogo e inventario</strong><span className="mt-0.5 block text-[var(--ink-muted)]">Hasta 100 productos de esta cuenta.</span></span></label>
            <div className="flex items-start gap-2 rounded-lg bg-[var(--brand-soft)] p-3 text-xs text-[var(--ink-subtle)]"><BookOpen size={15} className="mt-0.5 shrink-0 text-[var(--brand)]"/><span>Tus Skills y la memoria se agregan automáticamente. Codex consulta Conocimientos cuando hace falta; Claude recibe fragmentos relevantes automáticamente.</span></div>
          </fieldset>
        </aside>
      </div>}
    </section>
  );
}
