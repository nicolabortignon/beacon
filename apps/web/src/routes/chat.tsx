import {Button, ButtonGroup, Content, Heading, IllustratedMessage, InlineAlert} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useInfiniteQuery} from '@tanstack/react-query';
import {useRef} from 'react';
import {PageLayout} from '../app/PageLayout';
import {conversationItem} from '../chat/conversationItem';
import {NewChatButton} from '../chat/NewChatDialog';
import {CHAT_REFRESH_MS, conversationsQuery, listedConversations} from '../lib/chat';
import {errorMessage} from '../lib/errors';
import {useCurrentUser} from '../lib/session';
import {useShowMore} from '../lib/useShowMore';
import {useLivePollInterval} from '../live';
import {ConversationList} from '../ui/chat';

// The list, then "Show more" under it; neither widens the page.
const listArea = style({display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0});

/**
 * The reader's conversations, latest activity first, a page at a time, each with its unread
 * count; opening one goes to its page. "New chat" starts a one-to-one or a group.
 *
 * A normal page: the list is as tall as its rows and the window scrolls, so more load from "Show
 * more" under it (see useShowMore). New messages and conversations arrive live (chat/liveChat.ts);
 * without the realtime stream, it checks every minute, and when the window regains focus.
 */
export function ChatPage() {
  const readerId = useCurrentUser()?.id ?? '';
  const refetchInterval = useLivePollInterval(CHAT_REFRESH_MS);
  const conversations = useInfiniteQuery({...conversationsQuery, refetchInterval});
  const shown = listedConversations(conversations.data);
  const area = useRef<HTMLDivElement>(null);
  const {showMore, controls} = useShowMore(conversations, shown, area);

  return (
    <PageLayout title="Chat" isNarrow actions={<NewChatButton />}>
      <div ref={area} className={listArea}>
        {conversations.isError && shown.length === 0 ? (
          <IllustratedMessage styles={style({marginY: 32})}>
            <Heading level={2}>Your conversations couldn’t be loaded</Heading>
            <Content>{errorMessage(conversations.error)}</Content>
            <ButtonGroup>
              <Button variant="secondary" onPress={() => void conversations.refetch()}>
                Try again
              </Button>
            </ButtonGroup>
          </IllustratedMessage>
        ) : (
          <ConversationList
            items={shown.map(conversation => conversationItem(conversation, readerId))}
            loadingState={conversations.isPending ? 'loading' : 'idle'}
          />
        )}
        {conversations.hasNextPage && (
          <div ref={controls}>
            {conversations.isFetchNextPageError ? (
              <InlineAlert variant="negative">
                <Heading>More conversations couldn’t be loaded</Heading>
                <Content>
                  {errorMessage(conversations.error)}{' '}
                  <Button
                    variant="secondary"
                    isPending={conversations.isFetchingNextPage}
                    onPress={showMore}>
                    Try again
                  </Button>
                </Content>
              </InlineAlert>
            ) : (
              <Button
                variant="secondary"
                isPending={conversations.isFetchingNextPage}
                onPress={showMore}>
                Show more conversations
              </Button>
            )}
          </div>
        )}
      </div>
    </PageLayout>
  );
}
