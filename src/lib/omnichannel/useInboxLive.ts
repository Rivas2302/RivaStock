import { useEffect, useRef, useState } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from '../supabase';
import { rpc } from './api';

export type InboxLiveStatus = 'connecting' | 'live' | 'fallback';
type Refresh = () => Promise<void>;
type Table = 'omni_conversations' | 'omni_messages' | 'omni_notes' | 'omni_suggestions' | 'omni_outbox';
const tables: Table[] = ['omni_conversations', 'omni_messages', 'omni_notes', 'omni_suggestions', 'omni_outbox'];

// Realtime is a notification to re-read authorized data. Reconciliation also
// covers missed events, reconnects and deployments without the publication.
export function useInboxLive(
  selected: string | null, list: Refresh, detail: Refresh, onError?: (message: string) => void,
): InboxLiveStatus {
  const latest = useRef({ selected, list, detail, onError });
  latest.current = { selected, list, detail, onError };
  const [status, setStatus] = useState<InboxLiveStatus>('connecting');

  useEffect(() => {
    let disposed = false;
    let channel: RealtimeChannel | undefined;
    let owner: string | null = null;
    let connecting = false;
    let live = false;
    let pendingList = false, pendingDetail = false;
    let flushTimer: number | undefined;
    let retryTimer: number | undefined;
    let lastReconcile = 0;
    let listRunning=false, detailRunning=false, listAgain=false, detailAgain=false;
    const report=(error:unknown)=>latest.current.onError?.(error instanceof Error ? error.message : 'No se pudo sincronizar la bandeja.');
    function runList() {
      if (listRunning) {listAgain=true;return;}
      listRunning=true;
      void latest.current.list().catch(report).finally(()=>{
        listRunning=false;
        if (listAgain && !disposed && !document.hidden) {listAgain=false;runList();}
      });
    }
    function runDetail() {
      if (!latest.current.selected) return;
      if (detailRunning) {detailAgain=true;return;}
      detailRunning=true;
      void latest.current.detail().catch(report).finally(()=>{
        detailRunning=false;
        if (detailAgain && !disposed && !document.hidden) {detailAgain=false;runDetail();}
      });
    }

    function flush() {
      flushTimer = undefined;
      if (disposed || document.hidden) return;
      const refreshList = pendingList, refreshDetail = pendingDetail;
      pendingList = false; pendingDetail = false;
      if (refreshList) runList();
      if (refreshDetail) runDetail();
    }
    function schedule(listChanged: boolean, detailChanged: boolean, immediate = false) {
      pendingList ||= listChanged; pendingDetail ||= detailChanged;
      if (disposed || document.hidden) return;
      if (immediate) {
        if (flushTimer !== undefined) window.clearTimeout(flushTimer);
        flush();
      } else if (flushTimer === undefined) {
        flushTimer = window.setTimeout(flush, 150);
      }
    }
    function reconcile() {
      lastReconcile = Date.now();
      schedule(true, true, true);
    }
    function retry() {
      if (disposed || retryTimer !== undefined) return;
      retryTimer = window.setTimeout(() => {
        retryTimer = undefined;
        void connect();
      }, 8000);
    }
    async function connect() {
      if (disposed || channel || connecting) return;
      connecting = true;
      try {
        owner ??= await rpc<string | null>('omni_owner_for', { p_action: 'read' });
        if (disposed) return;
        if (!owner) throw new Error('Sin acceso a la bandeja');
        let next = supabase.channel('omni-inbox-' + crypto.randomUUID());
        for (const table of tables) {
          next = next.on('postgres_changes', {
            event: '*', schema: 'public', table, filter: 'owner_uid=eq.' + owner,
          }, payload => {
            if (disposed) return;
            const row = payload.new as Record<string, unknown>;
            const conversation = table === 'omni_conversations' ? row.id : row.conversation_id;
            const affectsSelection = Boolean(latest.current.selected) &&
              (!conversation || conversation === latest.current.selected);
            schedule(table === 'omni_conversations' || table === 'omni_messages', affectsSelection);
          });
        }
        channel = next;
        next.subscribe(state => {
          if (disposed || channel !== next) return;
          if (state === 'SUBSCRIBED') {
            live = true; setStatus('live'); reconcile();
          } else if (state === 'CHANNEL_ERROR' || state === 'TIMED_OUT' || state === 'CLOSED') {
            live = false; setStatus('fallback');
            // Supabase retries transient channel failures. A closed channel
            // needs a new subscription.
            if (state === 'CLOSED') {
              channel = undefined;
              void supabase.removeChannel(next);
              retry();
            }
          }
        });
      } catch {
        if (!disposed) { live = false; setStatus('fallback'); retry(); }
      } finally {
        connecting = false;
      }
    }
    const onReturn = () => {
      if (document.hidden) return;
      reconcile();
      if (!channel) void connect();
    };
    void connect();
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      if (!channel) void connect();
      const interval = live ? 60000 : 8000;
      if (Date.now() - lastReconcile >= interval) reconcile();
    }, 8000);
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('online', onReturn);
    window.addEventListener('focus', onReturn);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.clearTimeout(flushTimer);
      window.clearTimeout(retryTimer);
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('online', onReturn);
      window.removeEventListener('focus', onReturn);
      if (channel) void supabase.removeChannel(channel);
    };
  }, []);
  return status;
}
