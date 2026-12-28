import { useEffect, useState } from 'react';
import { rpc } from '../../lib/omnichannel/api';

const destinations = [
  ['atencion', 'Atención al cliente'],
  ['ventas', 'Ventas'], ['marketing', 'Marketing'], ['stock', 'Stock'],
  ['administracion', 'Administración'], ['interno', 'Asistente interno'],
] as const;
type Destination = typeof destinations[number][0];
type Grant = { version_id: string; destination: Destination };

export default function DocumentAudienceAccess({ documentId, versionId, canGrant }: {
  documentId: string; versionId: string | null; canGrant: boolean;
}) {
  const [grants, setGrants] = useState<Grant[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let active = true;
    setLoaded(false); setGrants([]); setError('');
    void rpc<Grant[]>('ai_document_source_manage', { p_action: 'list', p_document: documentId })
      .then(rows => { if (active) { setGrants(rows); setLoaded(true); } })
      .catch(() => { if (active) setError('No se pudieron consultar los permisos de esta versión.'); });
    return () => { active = false; };
  }, [documentId, versionId]);
  async function change(destination: Destination, granted: boolean) {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const rows = await rpc<Grant[]>('ai_document_source_manage', {
        p_action: granted ? 'revoke' : 'grant', p_document: documentId,
        p_version: versionId, p_destination: destination,
      });
      setGrants(rows);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo cambiar el permiso.');
    } finally { setBusy(false); }
  }
  return <section className="space-y-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4">
    <h3 className="font-bold">Uso por asistentes</h3>
    <p className="text-sm text-[var(--ink-muted)]">Cada destino requiere autorización para esta versión publicada e indexada. Una versión nueva necesita otra autorización.</p>
    {!versionId && <p className="text-sm">Publicá e indexá el documento para habilitar destinos.</p>}
    {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    {loaded && <div className="grid gap-2 sm:grid-cols-2">
      {destinations.map(([id, label]) => {
        const granted = grants.some(g => g.destination === id && g.version_id === versionId);
        return <label key={id} className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={granted} disabled={!canGrant || busy || !versionId}
            onChange={() => void change(id, granted)} />
          {label}
        </label>;
      })}
    </div>}
  </section>;
}
