import { readCorrectionProposal } from '../../lib/workspaceCorrection';
import StreamingAssistantMessage from './StreamingAssistantMessage';
import WorkspaceCorrectionProposal from './WorkspaceCorrectionProposal';

export default function WorkspaceAssistantResponse({ content, chatId, messageId, canWrite }: {
  content: string; chatId?: string; messageId: string; canWrite: boolean;
}) {
  const parsed=chatId?readCorrectionProposal(content):{text:content,proposal:null};
  return <>
    {parsed.text&&<StreamingAssistantMessage content={parsed.text}/>}
    {parsed.proposal&&chatId&&<WorkspaceCorrectionProposal key={messageId} proposal={parsed.proposal}
      chatId={chatId} messageId={messageId} canWrite={canWrite}/>}
  </>;
}
