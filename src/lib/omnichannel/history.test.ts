import { describe, expect, it, vi } from 'vitest';
import { importHistoryPage } from '../../../supabase/functions/_shared/omniHistory';
import { ZernioV2 } from '../../../supabase/functions/_shared/zernio';

describe('explicit history import', () => {
  it('scopes each page to the selected account and marks messages historical', async () => {
    const request = vi.fn(async (path: string) => path.startsWith('/conversations?')
      ? {data:[{id:'thread',accountId:'account',platform:'instagram',participantName:'Ana'}],pagination:{nextCursor:'next'}}
      : {data:[{id:'msg',accountId:'account',conversationId:'thread',direction:'incoming',message:'Hola',createdAt:'2025-01-01T00:00:00Z'}]});
    const ingest = vi.fn(async (_event: Record<string,unknown>) => {});
    const result = await importHistoryPage({request} as unknown as ZernioV2,'profile','account','instagram',null,ingest);
    expect(result).toEqual({next:{conversations:'next',messages:null},imported:1});
    expect(ingest).toHaveBeenCalledWith(expect.objectContaining({historical:true,accountId:'account',direction:'incoming'}));
    expect(request.mock.calls[1][0]).toContain('accountId=account');
  });
  it('skips conversations belonging to another account', async () => {
    const request = vi.fn(async () => ({data:[{id:'thread',accountId:'other',platform:'instagram'}]}));
    const ingest = vi.fn();
    expect(await importHistoryPage({request} as unknown as ZernioV2,'profile','account','instagram',null,ingest))
      .toEqual({next:null,imported:0});
    expect(ingest).not.toHaveBeenCalled();
  });
});
