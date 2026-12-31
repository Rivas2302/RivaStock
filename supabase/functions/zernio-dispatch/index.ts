import { cleanupTeachingMedia } from '../_shared/teachingMediaCleanup.ts';
import { cleanupMedia } from '../_shared/omniMediaStorage.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { dispatchOutbox } from '../_shared/omniDispatch.ts';
import { ZernioV2 } from '../_shared/zernio.ts';

const url = Deno.env.get('SUPABASE_URL') ?? '';
const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const key = Deno.env.get('ZERNIO_API_KEY') ?? '';
const secret = Deno.env.get('OMNI_DISPATCH_SECRET') ?? '';
const db = url && service ? createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}}) : null;
async function equal(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [x,y] = await Promise.all([a,b].map(s => crypto.subtle.digest('SHA-256',enc.encode(s))));
  const l = new Uint8Array(x), r = new Uint8Array(y);
  let diff = 0;
  for (let i=0;i<l.length;i++) diff |= l[i] ^ r[i];
  return diff === 0;
}
Deno.serve(async (req: Request) => {
  if (req.method !== 'POST' || req.headers.has('origin')) return new Response(null,{status:403});
  if (!db || !key || secret.length < 32) return new Response(null,{status:503});
  const auth = req.headers.get('authorization') ?? '';
  if (auth.length > 300 || !await equal(auth,`Bearer ${secret}`)) return new Response(null,{status:401});
  const {data,error} = await db.rpc('omni_outbox_due');
  if (error) return new Response(null,{status:503});
  const provider = new ZernioV2(key);
  let processed = 0;
  for (const row of data ?? []) {
    try { await dispatchOutbox(db,provider,row.owner_uid,row.id); processed++; }
    catch { /* The lease becomes uncertain after expiry. No blind resend. */ }
  }
  try { await cleanupMedia(db); } catch { /* Cleanup can be retried on the next run. */ }
  try{await cleanupTeachingMedia(db);}catch{/* Retry on the next dispatch tick. */}
  await db.rpc('ai_customer_preferences_expire');
  const { error: cleanupError } = await db.rpc('omni_retention_cleanup');
  return Response.json({processed, retentionOk: !cleanupError});
});
