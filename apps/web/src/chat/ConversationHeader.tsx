import {type Conversation, conversationTitle} from '@beacon/core';
import {
  ActionMenu,
  AlertDialog,
  Button,
  ButtonGroup,
  Content,
  Dialog,
  DialogContainer,
  Heading,
  InlineAlert,
  LinkButton,
  ListView,
  ListViewItem,
  MenuItem,
  Text,
  Tooltip,
  TooltipTrigger
} from '@react-spectrum/s2';
import ChevronLeftIcon from '@react-spectrum/s2/icons/ChevronLeft';
import LeaveIcon from '@react-spectrum/s2/icons/Leave';
import UserIcon from '@react-spectrum/s2/icons/User';
import UserGroupIcon from '@react-spectrum/s2/icons/UserGroup';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useNavigate} from '@tanstack/react-router';
import {useState} from 'react';
import {Initials} from '../app/Initials';
import {PageHeading} from '../app/PageHeading';
import {chatApi, conversationMembersQuery} from '../lib/chat';
import {errorMessage} from '../lib/errors';
import {personHref} from '../lib/links';
import {notificationKeys} from '../lib/notifications';
import {roleLine} from '../lib/people';
import {useCurrentUser} from '../lib/session';
import {toast} from '../lib/toast';
import {forgetConversation} from './chatCache';
import {conversationSubtitle, otherPerson} from './conversationItem';

// S2 gap: S2 has no page header for a conversation. This lays out S2 parts (LinkButton,
// Heading, ActionMenu) and Beacon's Initials (the person avatar, until photos arrive) in one row
// with the style macro.
const row = style({display: 'flex', alignItems: 'center', gap: 12, minWidth: 0});

const titles = style({display: 'flex', flexDirection: 'column', flexGrow: 1, minWidth: 0});

const heading = style({font: 'title-lg', color: 'heading', margin: 0, overflowWrap: 'anywhere'});

// Metadata: Geist Mono at a fixed 12px.
const subtitle = style({
  margin: 0,
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  color: 'gray-700'
});

type OpenDialog = 'people' | 'leave' | null;

/**
 * The top of a conversation's page: back to the list, who it's with (the page's heading), a line
 * about them, and More actions: View profile (one-to-ones), People and Leave conversation
 * (groups).
 */
export function ConversationHeader({conversation}: {conversation: Conversation}) {
  const title = conversationTitle(conversation);
  const other = otherPerson(conversation);
  const line = conversationSubtitle(conversation);
  const [dialog, setDialog] = useState<OpenDialog>(null);
  return (
    <div className={row}>
      {/* Icon-only, as a back control at the start of the row: named, with a tooltip. */}
      <TooltipTrigger>
        <LinkButton
          href="/chat"
          variant="secondary"
          fillStyle="outline"
          aria-label="All conversations">
          <ChevronLeftIcon />
        </LinkButton>
        <Tooltip>All conversations</Tooltip>
      </TooltipTrigger>
      <Initials name={title} id={other?.user.id} />
      <div className={titles}>
        <PageHeading styles={heading}>{title}</PageHeading>
        {line && <p className={subtitle}>{line}</p>}
      </div>
      <ActionMenu
        aria-label="More actions"
        align="end"
        onAction={key => {
          if (key === 'people' || key === 'leave') setDialog(key);
        }}>
        {other ? (
          <MenuItem id="profile" href={personHref(other.user.id)} textValue="View profile">
            <UserIcon />
            <Text slot="label">View profile</Text>
          </MenuItem>
        ) : null}
        {conversation.kind === 'group' ? (
          <MenuItem id="people" textValue="People">
            <UserGroupIcon />
            <Text slot="label">People</Text>
          </MenuItem>
        ) : null}
        {conversation.viewer.canLeave ? (
          <MenuItem id="leave" textValue="Leave conversation">
            <LeaveIcon />
            <Text slot="label">Leave conversation…</Text>
          </MenuItem>
        ) : null}
      </ActionMenu>
      <DialogContainer onDismiss={() => setDialog(null)}>
        {dialog === 'people' && (
          <PeopleDialog conversation={conversation} close={() => setDialog(null)} />
        )}
        {dialog === 'leave' && <LeaveDialog conversation={conversation} />}
      </DialogContainer>
    </div>
  );
}

/**
 * Everyone in a group, admins first, each linking to their profile. S2's Dialog renders its
 * children more than once, so the query lives here, in the component that renders it.
 */
function PeopleDialog({conversation, close}: {conversation: Conversation; close: () => void}) {
  const readerId = useCurrentUser()?.id;
  const members = useQuery(conversationMembersQuery(conversation.id));
  const items = members.data?.items ?? [];
  return (
    <Dialog size="M">
      <Heading slot="title">{`People (${conversation.memberCount})`}</Heading>
      <Content>
        {members.isError ? (
          <InlineAlert variant="negative">
            <Heading>The people in this conversation couldn’t be loaded</Heading>
            <Content>{errorMessage(members.error)}</Content>
          </InlineAlert>
        ) : (
          <ListView
            aria-label="People in this conversation"
            items={items.map(member => ({...member, id: member.user.id}))}
            selectionMode="none"
            overflowMode="wrap"
            loadingState={members.isPending ? 'loading' : 'idle'}>
            {member => {
              const name =
                member.user.id === readerId
                  ? `${member.user.displayName} (you)`
                  : member.user.displayName;
              const details = [
                member.role === 'admin' ? 'Admin' : null,
                member.active ? null : 'Deactivated',
                roleLine(member.user) || null
              ]
                .filter(Boolean)
                .join(' · ');
              return (
                <ListViewItem
                  id={member.user.id}
                  textValue={name}
                  href={personHref(member.user.id)}>
                  <Text slot="label">{name}</Text>
                  {details && <Text slot="description">{details}</Text>}
                </ListViewItem>
              );
            }}
          </ListView>
        )}
      </Content>
      <ButtonGroup>
        <Button variant="secondary" onPress={close}>
          Close
        </Button>
      </ButtonGroup>
    </Dialog>
  );
}

/** Asks before leaving a group; once left, the list opens and says so. */
function LeaveDialog({conversation}: {conversation: Conversation}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const readerId = useCurrentUser()?.id ?? '';
  const title = conversationTitle(conversation);
  const leave = useMutation({
    mutationFn: () => chatApi.removeMember(conversation.id, readerId),
    onSuccess: async () => {
      await navigate({to: '/chat'});
      forgetConversation(queryClient, conversation.id);
      void queryClient.invalidateQueries({queryKey: notificationKeys.unreadCounts()});
      toast('positive', `You left ${title}.`);
    },
    onError: error => toast('negative', `You couldn’t leave ${title}. ${errorMessage(error)}`)
  });
  return (
    <AlertDialog
      title={`Leave ${title}?`}
      variant="destructive"
      primaryActionLabel="Leave"
      cancelLabel="Cancel"
      onPrimaryAction={() => leave.mutate()}>
      You’ll stop getting its messages, and you can only come back if someone adds you again.
    </AlertDialog>
  );
}
