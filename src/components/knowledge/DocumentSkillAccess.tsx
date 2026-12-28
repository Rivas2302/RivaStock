import { useEffect, useState } from 'react';
import AIChangeReview from '../ai/AIChangeReview';
import { rpc } from '../../lib/omnichannel/api';

const destinations=[['atencion','Atención'],['ventas','Ventas'],['marketing','Marketing'],
  ['stock','Stock'],['administracion','Administración'],['interno','Asistente interno']] as const;
type Grant={version_id:string;destination:string};
type Skill=Grant & {description:string;conditions:string[];revision:string};
const field='block w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2 text-sm';
export default function DocumentSkillAccess({documentId,versionId,canWrite}:{documentId:string;versionId:string|null;canWrite:boolean}) {
  const [grants,setGrants]=useState<Grant[]>([]),[skills,setSkills]=useState<Skill[]>([]);
  const [destination,setDestination]=useState('atencion'),[description,setDescription]=useState(''),[conditions,setConditions]=useState('');
  const [change,setChange]=useState<Record<string,unknown>|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[editing,setEditing]=useState(false);
  useEffect(()=>{
    let live=true;setSkills([]);setGrants([]);setError('');setEditing(false);setChange(null);
    void Promise.all([rpc<Grant[]>('ai_document_source_manage',{p_action:'list',p_document:documentId}),
      rpc<Skill[]>('ai_skill_manage',{p_action:'list',p_document:documentId})])
      .then(([g,s])=>{if(live){setGrants(g);setSkills(s);}})
      .catch(()=>{if(live)setError('No se pudieron cargar las Skills.');});
    return ()=>{live=false;};
  },[documentId,versionId]);
  const current=skills.find(s=>s.version_id===versionId&&s.destination===destination);
  const authorized=grants.some(g=>g.version_id===versionId&&g.destination===destination);
  function edit(){
    setDescription(current?.description??'');setConditions(current?.conditions.join('\n')??'');setEditing(true);setError('');
  }
  async function save(remove=false){
    if(!versionId)return;
    if(destination==='atencion') {
      setChange({operation:remove?'remove':'save',document_id:documentId,version_id:versionId,
        previous_revision:current?.revision??null,description,conditions:conditions.split('\n').map(x=>x.trim()).filter(Boolean)});
      return;
    }
    setBusy(true);setError('');
    try {
      const rows=await rpc<Skill[]>('ai_skill_manage',{p_action:remove?'remove':'save',p_document:documentId,
        p_version:versionId,p_destination:destination,p_revision:current?.revision??null,
        p_description:description,p_conditions:conditions.split('\n').map(x=>x.trim()).filter(Boolean)});
      setSkills(rows);setEditing(false);
    } catch(e){setError(e instanceof Error?e.message:'No se pudo guardar la Skill.');}
    finally{setBusy(false);}
  }
  return <section className="space-y-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4">
    <h3 className="font-bold">Usar como Skill</h3>
    <p className="text-sm text-[var(--ink-muted)]">Elegí cuándo cargar este procedimiento para un destino autorizado. Los pasos nunca habilitan herramientas ni ejecutan código.</p>
    <fieldset disabled={!!change} className="space-y-3">
    <label className="text-sm">Destino<select className={field} value={destination} onChange={e=>{setDestination(e.target.value);setEditing(false);setError('');}}>
      {destinations.map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
    {!versionId||!authorized?<p className="text-sm">Publicá, indexá y autorizá esta versión para el destino elegido.</p>:<>
      {current&&!editing&&<p className="text-sm">{current.description} · {current.conditions.join(', ')}</p>}
      {!editing&&<div className="flex gap-3"><button disabled={!canWrite||busy} onClick={edit}>{current?'Editar Skill':'Registrar Skill'}</button>
        {current&&<button disabled={!canWrite||busy} onClick={()=>void save(true)}>Retirar</button>}</div>}
      {editing&&<div className="space-y-2">
        <label className="text-sm">Descripción<textarea className={field} maxLength={500} value={description} onChange={e=>setDescription(e.target.value)}/></label>
        <label className="text-sm">Cuándo usarla, una frase por línea<textarea className={field} maxLength={1452} rows={3} value={conditions} onChange={e=>setConditions(e.target.value)} placeholder="garantía de auriculares"/></label>
        <div className="flex gap-3"><button disabled={busy||description.trim().length<2||!conditions.trim()} onClick={()=>void save()}>Guardar</button>
          <button disabled={busy} onClick={()=>setEditing(false)}>Cancelar</button></div>
      </div>}
    </>}
    </fieldset>
    {change&&<AIChangeReview kind="skill" payload={change} onCancel={()=>setChange(null)} onApplied={()=>{
      setChange(null);setEditing(false);
      void rpc<Skill[]>('ai_skill_manage',{p_action:'list',p_document:documentId}).then(setSkills)
        .catch(()=>setError('El cambio se activó. Recargá para ver la Skill.'));
    }}/>}
    {error&&<p role="alert" className="text-sm text-red-600">{error}</p>}
  </section>;
}
