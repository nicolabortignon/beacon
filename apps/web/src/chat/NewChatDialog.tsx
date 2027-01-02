import {CHAT_LIMITS, type Conversation, type UserSummary} from '@beacon/core';
import {
  Button,
  ButtonGroup,
  Content,
  Dialog,
  DialogContainer,
  Heading,
  InlineAlert,
  Text,
  TextField
} from '@react-spectrum/s2';
import NewIcon from '@react-spectrum/s2/icons/New';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useNavigate} from '@tanstack/react-router';
import {useState} from 'react';
import {chatApi, chatKeys} from '../lib/chat';
import {errorMessage} from '../lib/errors';
import {formatWait} from '../lib/format';
import {problemOf} from '../lib/http';
import {directorySearch} from '../lib/people';
import {useCurrentUser} from '../lib/session';
import {PeoplePicker} from '../ui/PeoplePicker';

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
 * - Composes (all S2, in a `Dialog`): Beacon's shared `PeoplePicker` (`ui/PeoplePicker.tsx`,
 *   which names the S2 gap; the reader is left out of its matches) and a `TextField` for the
 *   group's name.
 * - Tokens: a 16 gap; S2's own inside each part.
 * - Behaviour: Tab moves through the picker (field → matches → chosen tags) → name → buttons;
 *   refusals show in an `InlineAlert` that takes focus.
 *
 * S2's Dialog renders its children more than once, so the state lives here, in the component
 * that renders it. (`Content`'s children are rendered once, so the picker keeps what's typed.)
 */
function NewChatDialog({close}: {close: () => void}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const readerId = useCurrentUser()?.id;
  const [chosen, setChosen] = useState<UserSummary[]>([]);
  const [name, setName] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const isGroup = chosen.length > 1;
  const isFull = chosen.length >= MAX_OTHERS;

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
          <PeoplePicker
            label="Find people"
            selectedLabel="People to chat with"
            selected={chosen}
            onSelectedChange={setChosen}
            search={directorySearch}
            exclude={readerId === undefined ? undefined : [readerId]}
            maxSelected={MAX_OTHERS}
            description={
              isFull ? `A group can have up to ${MAX_OTHERS} people besides you.` : undefined
            }
            autoFocus
          />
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
