export const agentAreas = [
  ['ventas','Ventas'],['marketing','Marketing'],['stock','Stock'],
  ['administracion','Administración'],['interno','Asistente interno'],
] as const;

export type AgentArea = typeof agentAreas[number][0];
export type AgentSetup = {
  step:'name'|'goal'|'area'|'review';
  name:string; goal:string; area:AgentArea|null;
};
export const initialAgentSetup:AgentSetup={step:'name',name:'',goal:'',area:null};

// Guided intake only prepares a form. Saving and granting permissions remain explicit.
export function advanceAgentSetup(state:AgentSetup,input:string):AgentSetup|null {
  const value=input.trim();
  if(state.step==='name' && value.length>=2 && value.length<=80)return {...state,name:value,step:'goal'};
  if(state.step==='goal' && value.length>=2 && value.length<=1200)return {...state,goal:value,step:'area'};
  if(state.step==='area') {
    const normalized=value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
    const area=agentAreas.find(([key,label])=>key===normalized || label.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase()===normalized);
    if(area)return {...state,area:area[0],step:'review'};
  }
  return null;
}
