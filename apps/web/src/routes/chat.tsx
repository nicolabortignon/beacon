import {Content, Heading, IllustratedMessage} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useInfiniteQuery} from '@tanstack/react-query';
import {DocumentTitle} from '../app/DocumentTitle';
import {SIDE_COLUMN} from '../app/frame';
import {PageLayout} from '../app/PageLayout';
import {Conversations} from '../chat/ConversationsPane';
import {NewChatButton} from '../chat/NewChatDialog';
import {conversationsQuery, listedConversations} from '../lib/chat';
import {useMediaQuery} from '../ui/useMediaQuery';

const centred = style({display: 'flex', flexGrow: 1, justifyContent: 'center', padding: 32});

/**
 * Chat's own page, `/chat`. Below 1280px, the reader's conversations (see `Conversations`) with
 * "New chat": a normal page, as tall as its list, that the window scrolls. From 1280px the list is
 * in the pane beside this one (chat/ChatLayout.tsx), and this pane asks the reader to choose a
 * conversation, or says there are none yet.
 */
export function ChatPage() {
  const isSplit = useMediaQuery(SIDE_COLUMN, false);
  if (isSplit) return <ChooseConversation />;
  return (
    <PageLayout title="Chat" actions={<NewChatButton />}>
      <Conversations />
    </PageLayout>
  );
}

/**
 * Beside the list, while no conversation is open. It shares the list's query (no request of its
 * own), so it knows when there's nothing to choose; meanwhile, and if the list fails, the list pane
 * says so.
 */
function ChooseConversation() {
  // The data, not the status: after a failed background refresh the status is `error` but the
  // list beside this pane keeps showing its rows, so this pane keeps asking too.
  const {data} = useInfiniteQuery(conversationsQuery);
  const isEmpty = data !== undefined && listedConversations(data).length === 0;
  return (
    <div className={centred}>
      <DocumentTitle page="Chat" />
      {data !== undefined && (
        <IllustratedMessage>
          {isEmpty ? (
            <>
              <Heading level={2}>No conversations yet</Heading>
              <Content>
                Start one with New chat, or with Message on a colleague’s profile.
              </Content>
            </>
          ) : (
            <>
              <Heading level={2}>Choose a conversation</Heading>
              <Content>Or start a new one with New chat</Content>
            </>
          )}
        </IllustratedMessage>
      )}
    </div>
  );
}
