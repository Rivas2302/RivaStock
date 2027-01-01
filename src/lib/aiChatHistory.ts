export function mergeChatItems<T extends {id:string;created_at:string}>(first:T[],second:T[]):T[] {
  return [...new Map([...first,...second].map(item=>[item.id,item])).values()]
    .sort((a,b)=>a.created_at.localeCompare(b.created_at)||a.id.localeCompare(b.id));
}
