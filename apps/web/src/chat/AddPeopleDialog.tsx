import {
  type AddConversationMembersRequest,
  addedPeopleMessage,
  CHAT_LIMITS,
  type Conversation,
  conversationTitle,
  peopleAdded,
  type UserSummary
} from '@beacon/core';
import {
  Button,
  ButtonGroup,
  Content,
  Dialog,
  Heading,
  InlineAlert,
  Radio,
  RadioGroup
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';
import {
  chatApi,
  chatKeys,
  conversationMembersQuery,
  conversationQuery,
  messagesQuery,
  newestMessage
} from '../lib/chat';
import {errorMessage} from '../lib/errors';
import {problemOf} from '../lib/http';
import {directorySearch} from '../lib/people';
import {useCurrentUser} from '../lib/session';
import {toast} from '../lib/toast';
import {PeoplePicker} from '../ui/PeoplePicker';

/** Why no more people can be added, once a group chat is full. */
export const CHAT_FULL_HELP = `A group chat can have up to ${CHAT_LIMITS.maxMembers} people.`;

/** Whether a group chat has as many people as it can. More actions then offers no Add people. */
export function isChatFull(conversation: Pick<Conversation, 'memberCount'>): boolean {
  return conversation.memberCount >= CHAT_LIMITS.maxMembers;
}

/** The answer to "Chat history", as the radio group's values. */
type HistoryChoice = 'new' | 'shared';

/** An addition as sent: the request, and who was known to be in the conversation then. */
interface Addition {
  request: AddConversationMembersRequest;
  knownIn: string[];
}

/** Why people couldn't be added, for the dialog's alert: the server's reason when it gave one. */
function addRefusal(error: unknown): string {
  const problem = problemOf(error);
  if (problem?.code === 'validation_failed') {
    const reason = problem.fieldErrors.userIds;
    if (reason) return reason;
  }
  return errorMessage(error, {
    forbidden: 'Only this group chat’s admins can add people to it.',
    validation_failed: 'Some of these people can’t be added. Check the list and try again.'
  });
}

/**
 * Adding people to a group chat, for its admins, with the choice to share its history (Bellatrix,
 * "Sharing a group chat's history"). Nothing custom: an S2 `Dialog` with Beacon's shared
 * `PeoplePicker` (`ui/PeoplePicker.tsx`, which names its S2 gap; everyone already in it is left
 * out of its matches), an S2 `RadioGroup` for the history, shown only when there's something to
 * share, an `InlineAlert` that takes focus for refusals (and a notice, which doesn't, when who's
 * in it couldn't be loaded), and a `ButtonGroup`. As a group's Add people
 * (`groups/AddMembersDialog.tsx`).
 * - Behaviour: focus starts in the search field; Tab moves through the picker → the choice
 *   (arrow keys move between its options) → Cancel → Add. While adding, the picker and the choice
 *   are disabled. Once added, a toast says how many people were added (and how many were in it
 *   already), People shows the server's answer, and the conversation and the list are loaded
 *   again. S2's `DialogContainer` gives focus back to More actions on closing.
 *
 * S2's Dialog renders its children more than once, so the state lives here, in the component
 * that renders it. (`Content`'s children are rendered once, so the picker keeps what's typed.)
 */
export function AddPeopleDialog({
  conversation: opened,
  close
}: {
  conversation: Conversation;
  close: () => void;
}) {
  const queryClient = useQueryClient();
  const readerId = useCurrentUser()?.id;
  // The conversation is loaded again as the dialog opens, so what it asks follows the server
  // (messages this tab didn't hear of included); until then, as the page has it.
  const conversation =
    useQuery({...conversationQuery(opened.id), refetchOnMount: 'always'}).data ?? opened;
  // The thread's messages as loaded, never fetched from here.
  const messages = useInfiniteQuery({...messagesQuery(opened.id), enabled: false});
  const members = useQuery(conversationMembersQuery(conversation.id));
  const [chosen, setChosen] = useState<UserSummary[]>([]);
  const [history, setHistory] = useState<HistoryChoice>('new');
  const [failure, setFailure] = useState<string | null>(null);
  const title = conversationTitle(conversation);
  // The admin has something to share only when they can see a message: whichever says so first,
  // the conversation (kept up to date as messages arrive, and loaded again now) or the thread.
  const canShare =
    conversation.lastMessage !== null || newestMessage(messages.data) !== undefined;
  // How many are in it: the people loaded, or until then the conversation's count.
  const count = members.data?.items.length ?? conversation.memberCount;
  const room = Math.max(0, CHAT_LIMITS.maxMembers - count);
  const isFull = chosen.length >= room;
  // Everyone in it, as far as it's known: the people loaded, or the few the conversation names.
  const inIt = [
    ...(readerId === undefined ? [] : [readerId]),
    ...(members.data?.items ?? conversation.members).map(person => person.user.id)
  ];

  // What's sent is the request itself, so what's said once it's done is what was sent.
  const add = useMutation({
    mutationFn: ({request}: Addition) => chatApi.addMembers(conversation.id, request),
    onSuccess: (everyone, {request, knownIn}) => {
      // The answer is everyone in it now, as People lists them.
      queryClient.setQueryData(chatKeys.members(conversation.id), everyone);
      void queryClient.invalidateQueries({
        queryKey: chatKeys.conversation(conversation.id),
        exact: true
      });
      void queryClient.invalidateQueries({queryKey: chatKeys.list(), exact: true});
      close();
      // The server skips people already in it, the list here may not have known of: the answer
      // says whom this added.
      const added = peopleAdded(everyone.items, request, {adderId: readerId ?? '', knownIn});
      toast('positive', addedPeopleMessage(title, request, added.length));
    },
    onError: error => setFailure(addRefusal(error))
  });

  return (
    <Dialog size="M">
      <Heading slot="title">{`Add people to ${title}`}</Heading>
      <Content>
        <div className={style({display: 'flex', flexDirection: 'column', gap: 16})}>
          {failure && (
            <InlineAlert variant="negative" autoFocus>
              <Content>{failure}</Content>
            </InlineAlert>
          )}
          {members.isError && !members.data && (
            // Only the few people the conversation names are left out of the matches.
            <InlineAlert variant="notice">
              <Heading>The people in this conversation couldn’t be loaded</Heading>
              <Content>
                Some of the people offered may be in it already. Adding them changes nothing for
                them.{' '}
                <Button
                  variant="secondary"
                  isPending={members.isFetching}
                  onPress={() => void members.refetch()}>
                  Try again
                </Button>
              </Content>
            </InlineAlert>
          )}
          <PeoplePicker
            label="Find people"
            selectedLabel="People to add"
            selected={chosen}
            onSelectedChange={setChosen}
            search={directorySearch}
            exclude={inIt}
            maxSelected={room}
            description={
              isFull ? CHAT_FULL_HELP : undefined
            }
            autoFocus
            isDisabled={add.isPending}
          />
          {canShare && (
            <RadioGroup
              label="Chat history"
              description="Everyone in this conversation can see which you chose."
              isDisabled={add.isPending}
              value={history}
              onChange={value => setHistory(value === 'shared' ? 'shared' : 'new')}>
              <Radio value="new" description="They can read messages sent from now on.">
                Only new messages
              </Radio>
              <Radio
                value="shared"
                description="They can also read earlier messages, as far back as you can.">
                Share the chat’s history
              </Radio>
            </RadioGroup>
          )}
        </div>
      </Content>
      <ButtonGroup>
        <Button variant="secondary" onPress={close}>
          Cancel
        </Button>
        <Button
          variant="accent"
          isDisabled={chosen.length === 0}
          isPending={add.isPending}
          onPress={() => {
            setFailure(null);
            const userIds = chosen.map(person => person.id);
            add.mutate({
              request: canShare ? {userIds, shareHistory: history === 'shared'} : {userIds},
              knownIn: inIt
            });
          }}>
          {chosen.length > 1 ? `Add ${chosen.length} people` : 'Add'}
        </Button>
      </ButtonGroup>
    </Dialog>
  );
}
