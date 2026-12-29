import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import AgentTrainingChat from '../../src/components/omnichannel/AgentTrainingChat';
import '../../src/index.css';

createRoot(document.getElementById('root')!).render(
  <MemoryRouter><main className="mx-auto max-w-3xl p-3"><AgentTrainingChat /></main></MemoryRouter>,
);
