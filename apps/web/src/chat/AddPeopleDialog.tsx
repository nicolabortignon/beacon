import {
  type AddConversationMembersRequest,
  CHAT_LIMITS,
  type Conversation,
  conversationTitle,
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
import {plural} from '../lib/format';
import {problemOf} from '../lib/http';
import {directorySearch} from '../lib/people';
import {useCurrentUser} from '../lib/session';
import {toast} from '../lib/toast';
import {PeoplePicker} from '../ui/PeoplePicker';

/** The answer to "Chat history", as the radio group's values. */
type HistoryChoice = 'new' | 'shared';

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
 * share, an `InlineAlert` that takes focus for refusals, and a `ButtonGroup`. As a group's Add
 * people (`groups/AddMembersDialog.tsx`).
 * - Behaviour: focus starts in the search field; Tab moves through the picker → the choice
 *   (arrow keys move between its options) → Cancel → Add. Once added, a toast says so, People
 *   shows the server's answer, and the conversation and the list are loaded again. S2's
 *   `DialogContainer` gives focus back to More actions on closing.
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
  const room = Math.max(0, CHAT_LIMITS.maxMembers - conversation.memberCount);
  const isFull = chosen.length >= room;
  // Everyone in it, as far as it's known: the people loaded, or the few the conversation names.
  const inIt = [
    ...(readerId === undefined ? [] : [readerId]),
    ...(members.data?.items ?? conversation.members).map(person => person.user.id)
  ];

  // What's sent is the request itself, so what's said once it's done is what was sent.
  const add = useMutation({
    mutationFn: (request: AddConversationMembersRequest) =>
      chatApi.addMembers(conversation.id, request),
    onSuccess: (everyone, request) => {
      // The answer is everyone in it now, as People lists them.
      queryClient.setQueryData(chatKeys.members(conversation.id), everyone);
      void queryClient.invalidateQueries({
        queryKey: chatKeys.conversation(conversation.id),
        exact: true
      });
      void queryClient.invalidateQueries({queryKey: chatKeys.list(), exact: true});
      close();
      const added = `Added ${plural(request.userIds.length, 'person', 'people')} to ${title}.`;
      toast(
        'positive',
        request.shareHistory === true ? `${added} They can read the chat’s history.` : added
      );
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
          <PeoplePicker
            label="Find people"
            selectedLabel="People to add"
            selected={chosen}
            onSelectedChange={setChosen}
            search={directorySearch}
            exclude={inIt}
            maxSelected={room}
            description={
              isFull
                ? `A group chat can have up to ${CHAT_LIMITS.maxMembers} people.`
                : undefined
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
            add.mutate(canShare ? {userIds, shareHistory: history === 'shared'} : {userIds});
          }}>
          {chosen.length > 1 ? `Add ${chosen.length} people` : 'Add'}
        </Button>
      </ButtonGroup>
    </Dialog>
  );
}
