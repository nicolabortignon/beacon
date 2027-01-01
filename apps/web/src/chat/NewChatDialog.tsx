import {CHAT_LIMITS, type Conversation, type UserSummary} from '@beacon/core';
import {
  Button,
  ButtonGroup,
  Content,
  Dialog,
  DialogContainer,
  Heading,
  InlineAlert,
  ListView,
  ListViewItem,
  SearchField,
  Tag,
  TagGroup,
  Text,
  TextField
} from '@react-spectrum/s2';
import NewIcon from '@react-spectrum/s2/icons/New';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {keepPreviousData, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useNavigate} from '@tanstack/react-router';
import {useEffect, useState} from 'react';
import {accountsApi} from '../lib/accounts';
import {chatApi, chatKeys} from '../lib/chat';
import {errorMessage} from '../lib/errors';
import {formatWait} from '../lib/format';
import {problemOf} from '../lib/http';
import {roleLine} from '../lib/people';
import {useCurrentUser} from '../lib/session';

/** Typing pauses this long before people are searched. */
const PEOPLE_SEARCH_DELAY_MS = 250;

/** People besides the reader a group can have. */
const MAX_OTHERS = CHAT_LIMITS.maxMembers - 1;

/** The "New chat" button and its dialog. The conversation opens once it's started. */
export function NewChatButton() {
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <Button variant="accent" onPress={() => setOpen(true)}>
        <NewIcon />
        <Text>New chat</Text>
      </Button>
      <DialogContainer onDismiss={() => setOpen(false)}>
        {isOpen && <NewChatDialog close={() => setOpen(false)} />}
      </DialogContainer>
    </>
  );
}

/** Why a chat couldn't be started, for the reader. */
export function startRefusal(error: unknown): string {
  const problem = problemOf(error);
  if (problem?.code === 'rate_limited') {
    return `You’re starting chats quickly. Try again ${formatWait(problem.retryAfterSeconds)}.`;
  }
  return errorMessage(error, {
    validation_failed:
      'Some of these people can’t be added to a chat. Remove them and try again.'
  });
}

/**
 * Choosing who to chat with. One person starts (or opens) the one-to-one with them; two or more
 * start a group, which can be named.
 * - S2 gap (S2 1.9.0): no multi-person picker. `ComboBox` picks one value and always allows an
 *   empty collection, so clearing it after each choice reopens an empty "No results" list, which
 *   hides the rest of the dialog from screen readers; `Picker` can't search.
 * - Composes (all S2): `SearchField` (Enter chooses the first match), a `ListView` of matches
 *   (pressing one chooses it; the reader and anyone chosen are left out), a `TagGroup` of the
 *   people chosen (removable), a `TextField` for the group's name, in a `Dialog`.
 * - Tokens: a 16 gap; S2's own inside each part.
 * - Behaviour: Tab moves field → matches (arrow keys, Enter) → chosen tags (Delete removes) →
 *   name → buttons; refusals show in an `InlineAlert` that takes focus.
 * - Exit: an S2 people picker (a multi-select `ComboBox` with tags).
 *
 * S2's Dialog renders its children more than once, so the state lives here, in the component
 * that renders it.
 */
function NewChatDialog({close}: {close: () => void}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const readerId = useCurrentUser()?.id;
  const [input, setInput] = useState('');
  const [q, setQ] = useState('');
  const [chosen, setChosen] = useState<UserSummary[]>([]);
  const [name, setName] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setQ(input.trim()), PEOPLE_SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [input]);

  const people = useQuery({
    queryKey: ['users', 'directory', 'pick', q],
    queryFn: ({signal}) => accountsApi.directory({q, limit: 10}, signal),
    enabled: q !== '',
    placeholderData: keepPreviousData
  });
  const isGroup = chosen.length > 1;
  const isFull = chosen.length >= MAX_OTHERS;
  // Nothing while the field is empty: choosing someone empties it.
  const suggestions =
    q === '' || input.trim() === ''
      ? []
      : (people.data?.items ?? []).filter(
          person => person.id !== readerId && !chosen.some(choice => choice.id === person.id)
        );

  const start = useMutation({
    mutationFn: (): Promise<Conversation> => {
      const [only] = chosen;
      if (!isGroup && only) return chatApi.startDirect(only.id);
      return chatApi.create({memberIds: chosen.map(person => person.id), name: name.trim() || null});
    },
    onSuccess: conversation => {
      queryClient.setQueryData(chatKeys.conversation(conversation.id), conversation);
      void queryClient.invalidateQueries({queryKey: chatKeys.list(), exact: true});
      close();
      void navigate({to: '/chat/$id', params: {id: conversation.id}});
    },
    onError: error => setFailure(startRefusal(error))
  });

  function choose(person: UserSummary | undefined) {
    if (!person || isFull) return;
    setChosen(previous => [...previous, person]);
    setInput('');
  }

  return (
    <Dialog size="M">
      <Heading slot="title">New chat</Heading>
      <Content>
        <div className={style({display: 'flex', flexDirection: 'column', gap: 16})}>
          {failure && (
            <InlineAlert variant="negative" autoFocus>
              <Content>{failure}</Content>
            </InlineAlert>
          )}
          <SearchField
            label="Find people"
            description={
              isFull
                ? `A group can have up to ${MAX_OTHERS} people besides you.`
                : 'Search by name, email address, job title or department.'
            }
            value={input}
            onChange={setInput}
            onSubmit={() => choose(suggestions[0])}
            isDisabled={isFull}
            autoFocus
          />
          <ListView
            aria-label="Matching people"
            items={suggestions}
            selectionMode="none"
            overflowMode="wrap"
            onAction={key => choose(suggestions.find(person => person.id === key))}
            renderEmptyState={() =>
              input.trim() === ''
                ? 'Matches appear here as you type.'
                : people.isFetching || q !== input.trim()
                  ? 'Searching…'
                  : `No one else matches “${q}”.`
            }>
            {person => (
              <ListViewItem id={person.id} textValue={person.displayName}>
                <Text slot="label">{person.displayName}</Text>
                {roleLine(person) && <Text slot="description">{roleLine(person)}</Text>}
              </ListViewItem>
            )}
          </ListView>
          <TagGroup
            label={`People to chat with (${chosen.length})`}
            items={chosen}
            onRemove={keys =>
              setChosen(previous => previous.filter(person => !keys.has(person.id)))
            }
            renderEmptyState={() => 'No one chosen yet.'}>
            {person => <Tag id={person.id}>{person.displayName}</Tag>}
          </TagGroup>
          {isGroup && (
            <TextField
              label="Group name"
              description="Optional. Without a name, the group is named after its people."
              value={name}
              onChange={setName}
              maxLength={CHAT_LIMITS.nameMaxLength}
            />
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
          isPending={start.isPending}
          onPress={() => {
            setFailure(null);
            start.mutate();
          }}>
          {isGroup ? 'Start group chat' : 'Start chat'}
        </Button>
      </ButtonGroup>
    </Dialog>
  );
}
