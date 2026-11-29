import { supabase } from './supabase';
import type { AuditEvent } from '../types';

export interface AuditTrailFilters {
  search: string;
  entityType: string;
  action: string;
  actorUid: string;
  from: string | null;
  to: string | null;
}

export interface AuditTrailChange {
  field: string;
  before: unknown;
  after: unknown;
}

export interface AuditTrailEvent extends AuditEvent {
  actorName: string | null;
  subject: string | null;
  sourceType: string;
  sourceId?: string;
  changes: AuditTrailChange[];
  changeCount: number;
  detailState: 'changed' | 'unchanged' | 'inserted' | 'deleted' | 'missing';
  operationId: string | null;
}

export interface AuditEventFacet {
  type: 'actor' | 'action' | 'entity' | 'range';
  value: string;
  label: string;
}

interface AuditTrailRow {
  id: string;
  actor_uid: string | null;
  actor_name: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  source_type: string;
  source_id: string | null;
  created_at: string;
  subject: string | null;
  changes: AuditTrailChange[] | null;
  change_count: number | null;
  detail_state: AuditTrailEvent['detailState'];
  operation_id: string | null;
  metadata: Record<string, unknown> | null;
  total_count: number | string;
  range_from: string | null;
  range_to: string | null;
}

function toEvent(row: AuditTrailRow, ownerUid: string): AuditTrailEvent {
  return {
    id: row.id,
    ownerUid,
    actorUid: row.actor_uid ?? undefined,
    actorName: row.actor_name,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id ?? undefined,
    sourceType: row.source_type,
    sourceId: row.source_id ?? undefined,
    createdAt: row.created_at,
    subject: row.subject,
    changes: Array.isArray(row.changes) ? row.changes : [],
    changeCount: Number(row.change_count ?? 0),
    detailState: row.detail_state,
    operationId: row.operation_id,
    metadata: row.metadata ?? undefined,
  };
}

export async function getAuditEventFacets(): Promise<AuditEventFacet[]> {
  const { data, error } = await supabase.rpc('get_audit_event_facets');
  if (error) throw new Error(`[auditTrail.facets] ${error.message}`);
  return (data ?? []).map((row) => ({
    type: row.facet_type as AuditEventFacet['type'],
    value: row.facet_value,
    label: row.facet_label,
  }));
}

export async function searchAuditEvents(
  ownerUid: string,
  filters: AuditTrailFilters,
  limit = 50,
  offset = 0,
  includeDetails = false,
): Promise<{ events: AuditTrailEvent[]; total: number; range: { from: string | null; to: string | null } }> {
  const { data, error } = await supabase.rpc('search_audit_events', {
    p_search: filters.search.trim() || null,
    p_entity_type: filters.entityType || null,
    p_action: filters.action || null,
    p_actor_uid: filters.actorUid || null,
    p_from: filters.from,
    p_to: filters.to,
    p_limit: limit,
    p_offset: offset,
    p_include_details: includeDetails,
  });
  if (error) throw new Error(`[auditTrail.search] ${error.message}`);
  const rows = (data ?? []) as AuditTrailRow[];
  return {
    events: rows.map((row) => toEvent(row, ownerUid)),
    total: Number(rows[0]?.total_count ?? 0),
    range: { from: rows[0]?.range_from ?? null, to: rows[0]?.range_to ?? null },
  };
}

export async function loadAuditEventDetails(ownerUid: string, eventId: string): Promise<Record<string, unknown>> {
  const { data, error } = await supabase
    .from('audit_events')
    .select('metadata')
    .eq('user_id', ownerUid)
    .eq('id', eventId)
    .maybeSingle();
  if (error) throw new Error(`[auditTrail.details] ${error.message}`);
  if (!data || !data.metadata || typeof data.metadata !== 'object' || Array.isArray(data.metadata)) {
    return {};
  }
  return data.metadata as Record<string, unknown>;
}

export async function loadAllAuditEvents(
  ownerUid: string,
  filters: AuditTrailFilters,
): Promise<AuditTrailEvent[]> {
  const batchSize = 500;
  const events: AuditTrailEvent[] = [];
  let offset = 0;
  let total = 0;
  do {
    const page = await searchAuditEvents(ownerUid, filters, batchSize, offset, true);
    if (offset === 0) total = page.total;
    if (page.events.length === 0) break;
    events.push(...page.events);
    offset += page.events.length;
  } while (offset < total);
  return events;
}
