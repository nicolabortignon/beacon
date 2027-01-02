/**
 * The reader's conversations (Atria), as Chat shows them in two places (Hadar,
 * docs/plans/2027-01-02-hadar-full-width.md): the Chat page's list below 1280px, and the list pane
 * of the chat split view from 1280px, beside the open conversation.
 *
 * A composition of S2 components with no look of its own: Beacon's `ConversationList` (an S2
 * `ListView`), S2 `Button` for "Show more" and "New chat", `InlineAlert` and `IllustratedMessage`
 * when the list can't be loaded (playbook §4.2), and `PageHeading` (S2 `Heading`).
 */
import {
  Button,
  ButtonGroup,
  Content,
  Heading,
  IllustratedMessage,
  InlineAlert
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useInfiniteQuery} from '@tanstack/react-query';
import {useRef} from 'react';
import {PageHeading} from '../app/PageHeading';
import {CHAT_REFRESH_MS, conversationsQuery, listedConversations} from '../lib/chat';
import {errorMessage} from '../lib/errors';
import {useCurrentUser} from '../lib/session';
import {useShowMore} from '../lib/useShowMore';
import {useLivePollInterval} from '../live';
import {ConversationList} from '../ui/chat';
import {NewChatButton} from './NewChatDialog';
import {useConversationItems} from './useChatPresence';

// The list, then "Show more" under it; neither widens the page or the pane.
const listArea = style({display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0});

const paneHeader = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 16
});

// As PageLayout's heading, so the pane reads as the Chat page it stands in for.
const heading = style({font: 'heading-xl', color: 'heading', margin: 0});

interface ConversationsProps {
  /** The conversation open beside the list, marked in it. */
  currentId?: string;
  /**
   * Whether the list says so when there are no conversations. The split view's "choose" pane says
   * it in its place, so the list doesn't say it twice.
   */
  showsEmptyState?: boolean;
}

/**
 * The reader's conversations, latest activity first, a page at a time, each with its unread
 * count; opening one goes to its page. It grows with its rows, and more load from "Show more"
 * under it (see useShowMore). New messages and conversations arrive live (chat/liveChat.ts), and
 * so do who is typing and whether a one-to-one's other person is active (Betelgeuse);
 * without the realtime stream, it checks every minute, and when the window regains focus.
 */
export function Conversations({currentId, showsEmptyState = true}: ConversationsProps) {
  const readerId = useCurrentUser()?.id ?? '';
  const refetchInterval = useLivePollInterval(CHAT_REFRESH_MS);
  const conversations = useInfiniteQuery({...conversationsQuery, refetchInterval});
  const shown = listedConversations(conversations.data);
  const area = useRef<HTMLDivElement>(null);
  const {showMore, controls} = useShowMore(conversations, shown, area);
  const isEmpty = conversations.isSuccess && shown.length === 0;
  const items = useConversationItems(shown, readerId);

  return (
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
      ) : isEmpty && !showsEmptyState ? null : (
        <ConversationList
          items={items}
          loadingState={conversations.isPending ? 'loading' : 'idle'}
          currentId={currentId}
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
  );
}

/**
 * The split view's list pane: "Chat", "New chat" (the view's one accent) and the conversations,
 * the open one marked. While no conversation is open, "Chat" is the page's h1 (the focus target
 * after navigating); beside an open conversation, whose title is the h1, it's an h2.
 */
export function ConversationsPane({currentId}: {currentId?: string}) {
  return (
    <>
      <div className={paneHeader}>
        {currentId ? (
          <h2 className={heading}>Chat</h2>
        ) : (
          <PageHeading styles={heading}>Chat</PageHeading>
        )}
        <NewChatButton />
      </div>
      <Conversations currentId={currentId} showsEmptyState={currentId !== undefined} />
    </>
  );
}
