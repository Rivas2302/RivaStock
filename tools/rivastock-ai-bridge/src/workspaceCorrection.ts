// Reviewed correction excerpts belong to the chat, never automatic shared memory.
export function isWorkspaceCorrectionRequest(input:string):boolean {
  return input.trimStart().startsWith('Modo de corrección del agente.');
}
