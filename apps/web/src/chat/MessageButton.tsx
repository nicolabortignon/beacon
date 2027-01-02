import type {UserSummary} from '@beacon/core';
import {Button, Text} from '@react-spectrum/s2';
import ChatIcon from '@react-spectrum/s2/icons/Chat';
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useNavigate} from '@tanstack/react-router';
import {chatApi, chatKeys} from '../lib/chat';
import {toast, tryAgain} from '../lib/toast';
import {startRefusal} from './NewChatDialog';

/**
 * "Message" on someone's profile: opens the reader's one-to-one with them, starting it if there's
 * none yet. For active people other than the reader.
 */
export function MessageButton({person}: {person: Pick<UserSummary, 'id' | 'displayName'>}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const start = useMutation({
    mutationFn: () => chatApi.startDirect(person.id),
    onSuccess: conversation => {
      queryClient.setQueryData(chatKeys.conversation(conversation.id), conversation);
      void navigate({to: '/chat/$id', params: {id: conversation.id}});
    },
    onError: error =>
      toast(
        'negative',
        `A chat with ${person.displayName} couldn’t be started. ${startRefusal(error)}`,
        tryAgain(error, () => start.mutate())
      )
  });
  return (
    <Button variant="accent" isPending={start.isPending} onPress={() => start.mutate()}>
      <ChatIcon />
      <Text>Message</Text>
    </Button>
  );
}
