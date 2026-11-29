import { beforeEach, describe, expect, it, vi } from 'vitest';

const { from, rpc } = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock('./supabase', () => ({ supabase: { from, rpc } }));
import { loadAllAuditEvents, loadAuditEventDetails, searchAuditEvents } from './auditTrail';

const ownerUid = '20000000-0000-4000-8000-000000000001';
const filters = { search: 'smartwatch', entityType: 'products', action: 'update', actorUid: ownerUid, from: '2026-11-01T03:00:00.000Z', to: null };

function auditRow(id: string, totalCount: number, metadata: Record<string, unknown> | null = null) {
  return {
    id, actor_uid: ownerUid, actor_name: 'Kevin Riva', action: 'update', entity_type: 'products',
    entity_id: 'product-1', source_type: 'products', source_id: 'product-1',
    created_at: '2026-11-28T12:00:00.000Z', subject: 'Reloj smartwatch',
    changes: [{ field: 'stock', before: 1, after: 0 }], change_count: 1,
    detail_state: 'changed', operation_id: null, metadata, total_count: totalCount,
    range_from: '2026-11-01T12:00:00.000Z', range_to: '2026-11-28T12:00:00.000Z',
  };
}

beforeEach(() => { from.mockReset(); rpc.mockReset(); });

describe('audit trail query client', () => {
  it('requests one 50-event page without snapshots and maps its count and summary', async () => {
    rpc.mockResolvedValueOnce({ data: [auditRow('event-1', 121)], error: null });
    const result = await searchAuditEvents(ownerUid, filters, 50, 0);

    expect(rpc).toHaveBeenCalledWith('search_audit_events', {
      p_search: 'smartwatch', p_entity_type: 'products', p_action: 'update', p_actor_uid: ownerUid,
      p_from: filters.from, p_to: null, p_limit: 50, p_offset: 0, p_include_details: false,
    });
    expect(result.total).toBe(121);
    expect(result.events[0]).toMatchObject({
      ownerUid, subject: 'Reloj smartwatch', detailState: 'changed',
      changes: [{ field: 'stock', before: 1, after: 0 }], metadata: undefined,
    });
    expect(result.range).toEqual({ from: filters.from.replace('03:00:00.000Z', '12:00:00.000Z'), to: '2026-11-28T12:00:00.000Z' });
  });

  it('loads snapshots only for the selected owner and event', async () => {
    const builder = {
      select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn().mockResolvedValue({ data: { metadata: { before: { stock: 1 }, after: { stock: 0 } } }, error: null }),
    };
    builder.select.mockReturnValue(builder);
    builder.eq.mockReturnValue(builder);
    from.mockReturnValue(builder);

    await expect(loadAuditEventDetails(ownerUid, 'event-1')).resolves.toEqual({ before: { stock: 1 }, after: { stock: 0 } });
    expect(from).toHaveBeenCalledWith('audit_events');
    expect(builder.select).toHaveBeenCalledWith('metadata');
    expect(builder.eq).toHaveBeenNthCalledWith(1, 'user_id', ownerUid);
    expect(builder.eq).toHaveBeenNthCalledWith(2, 'id', 'event-1');
  });

  it('fetches every export batch with the same filters and details enabled', async () => {
    const first = Array.from({ length: 500 }, (_, index) => auditRow(`event-${index}`, 502, { before: {}, after: {} }));
    const last = [auditRow('event-500', 502, { before: {}, after: {} }), auditRow('event-501', 502, { before: {}, after: {} })];
    rpc.mockResolvedValueOnce({ data: first, error: null }).mockResolvedValueOnce({ data: last, error: null });

    const events = await loadAllAuditEvents(ownerUid, filters);
    expect(events).toHaveLength(502);
    expect(rpc).toHaveBeenNthCalledWith(1, 'search_audit_events', expect.objectContaining({ p_limit: 500, p_offset: 0, p_include_details: true, p_search: 'smartwatch' }));
    expect(rpc).toHaveBeenNthCalledWith(2, 'search_audit_events', expect.objectContaining({ p_limit: 500, p_offset: 500, p_include_details: true, p_search: 'smartwatch' }));
  });
});
