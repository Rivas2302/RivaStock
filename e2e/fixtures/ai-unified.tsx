import { createRoot } from 'react-dom/client';
import DocumentSkillAccess from '../../src/components/knowledge/DocumentSkillAccess';
import '../../src/index.css';

const params=new URLSearchParams(location.search);
document.documentElement.classList.toggle('dark',params.get('theme')==='dark');
createRoot(document.getElementById('root')!).render(
  <main style={{maxWidth:900,margin:'auto',padding:8}}>
    <DocumentSkillAccess documentId="10000000-0000-4000-8000-000000000001"
      versionId="20000000-0000-4000-8000-000000000001" canWrite={params.get('readonly')!=='1'}/>
  </main>,
);
