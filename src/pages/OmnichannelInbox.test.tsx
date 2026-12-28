// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OmnichannelInbox from './OmnichannelInbox';

const mocks = vi.hoisted(() => ({
  operate: vi.fn(), channelAction: vi.fn(), rpc:vi.fn(), upload:vi.fn(),
  conversation: { id:'c1', contact_name:'Ana', contact_phone:'+5492302555010', channel:'whatsapp',
    control:'human', assigned_uid:null, version:1, unread:0, last_at:'2026-12-27T16:00:00Z', last_message:'Hola' },
}));
vi.mock('../AuthContext', () => ({ useAuth: () => ({ isOwner:false, permissions:{pedidos:{write:true}} }) }));
vi.mock('../lib/omnichannel/useInboxLive', () => ({ useInboxLive: () => 'live' }));
vi.mock('../lib/omnichannel/api', () => ({
  channelNames: { whatsapp:'WhatsApp', instagram:'Instagram', facebook:'Messenger' },
  contactLabel: () => 'Ana',
  rpc: mocks.rpc,
  operate: mocks.operate, channelAction: mocks.channelAction, loadImage: vi.fn(),
}));
vi.mock('../lib/supabase', () => ({
  supabase: { storage:{from:()=>({uploadToSignedUrl:mocks.upload})}, from: (table:string) => {
    const q = {
      select: () => q, eq: () => q, order: () => q, limit: () => q, range: () => q,
      maybeSingle: async () => ({ data: table === 'omni_conversations' ? mocks.conversation : null, error:null }),
      then: (resolve: (v:unknown) => void) => Promise.resolve({data:[],error:null}).then(resolve),
    };
    return q;
  } },
}));
let root:Root, host:HTMLDivElement;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT:boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('matchMedia', () => ({ matches:true, addEventListener:vi.fn(), removeEventListener:vi.fn() }));
  vi.stubGlobal('URL',Object.assign(URL,{createObjectURL:vi.fn(()=> 'blob:test'),revokeObjectURL:vi.fn()}));
  mocks.rpc.mockReset().mockImplementation(async (name:string)=> name === 'omni_conversation_list' ? [mocks.conversation] : name === 'omni_queue_media' ? {outbox_id:'media-out'} : []);
  mocks.upload.mockReset().mockResolvedValue({error:null});
  mocks.operate.mockReset().mockResolvedValue({ outbox_id:'o1' });
  mocks.channelAction.mockReset().mockResolvedValue({ ok:true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});
describe('bandeja de conversación', () => {
  it('muestra los detalles sin ofrecer acciones de CRM', async () => {
    await act(async () => root.render(<OmnichannelInbox />));
    await act(async () => host.querySelector<HTMLButtonElement>('.omni-conversation')!.click());
    const openDetails = host.querySelector<HTMLButtonElement>('[aria-label="Abrir detalles del contacto"]');
    if (openDetails) await act(async () => openDetails.click());
    const details = host.querySelector('.omni-details');
    expect(details).not.toBeNull();
    expect(details?.textContent).not.toContain('Preparar acción de CRM');
  });
  it('enfoca el editor en PC y envía sin confirmación', async () => {
    const confirm = vi.spyOn(window,'confirm').mockReturnValue(false);
    await act(async () => root.render(<OmnichannelInbox />));
    const row = host.querySelector<HTMLButtonElement>('.omni-conversation')!;
    await act(async () => row.click());
    const input = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Escribir mensaje"]')!;
    expect(document.activeElement).toBe(input);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(input,'Hola');
      input.dispatchEvent(new Event('input',{bubbles:true}));
    });
    await act(async () => { input.form!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})); });
    expect(confirm).not.toHaveBeenCalled();
    expect(mocks.operate).toHaveBeenCalledWith('send','c1',expect.objectContaining({body:'Hola'}));
    expect(mocks.channelAction).toHaveBeenCalledWith('dispatch',{id:'o1'});
  });
  it('sube un adjunto privado y lo encola sin confirmación', async () => {
    const confirm=vi.spyOn(window,'confirm').mockReturnValue(false);
    mocks.channelAction.mockImplementation(async (action:string)=>action === 'media-prepare'
      ? {id:'m1',path:'private/foto.jpg',token:'token',mime:'image/jpeg'} : {ok:true});
    await act(async()=>root.render(<OmnichannelInbox/>));
    await act(async()=>host.querySelector<HTMLButtonElement>('.omni-conversation')!.click());
    const input=host.querySelector<HTMLInputElement>('input[type=file]')!;
    const file=new File([new Uint8Array([255,216,255,0])],'foto.jpg',{type:'image/jpeg'});
    Object.defineProperty(input,'files',{value:[file],configurable:true});
    await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
    await act(async()=>host.querySelector('form.omni-composer')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
    expect(mocks.upload).toHaveBeenCalledWith('private/foto.jpg','token',file,{contentType:'image/jpeg'});
    expect(mocks.rpc).toHaveBeenCalledWith('omni_queue_media',expect.objectContaining({p_conversation:'c1',p_media:'m1'}));
    expect(mocks.channelAction).toHaveBeenCalledWith('dispatch',{id:'media-out'});
    expect(confirm).not.toHaveBeenCalled();
  });
  it('inserta un emoji en el mensaje sin enviarlo', async () => {
    await act(async () => root.render(<OmnichannelInbox />));
    await act(async () => host.querySelector<HTMLButtonElement>('.omni-conversation')!.click());
    const input = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Escribir mensaje"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(input,'Hola ');
      input.dispatchEvent(new Event('input',{bubbles:true}));
    });
    input.setSelectionRange(5,5);
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Elegir emoji"]')!.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Insertar 😊"]')!.click());
    expect(input.value).toBe('Hola 😊');
    expect(mocks.operate).not.toHaveBeenCalled();
  });
});
