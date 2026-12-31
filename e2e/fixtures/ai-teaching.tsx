import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import AgentTrainingChat from '../../src/components/omnichannel/AgentTrainingChat';
import { supabase } from '../../src/lib/supabase';
import '../../src/index.css';

createRoot(document.getElementById('root')!).render(
  <MemoryRouter><main className="mx-auto max-w-3xl p-3">
    <button onClick={async () => { await supabase.auth.signOut(); window.location.assign('/login'); }}>Cerrar sesión de prueba</button>
    <AgentTrainingChat />
  </main></MemoryRouter>,
);
