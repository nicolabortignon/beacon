import {type Conversation, conversationTitle, memberHistoryLine} from '@beacon/core';
import {
  ActionMenu,
  AlertDialog,
  Breadcrumb,
  Breadcrumbs,
  Button,
  ButtonGroup,
  Content,
  Dialog,
  DialogContainer,
  Heading,
  InlineAlert,
  ListView,
  ListViewItem,
  MenuItem,
  StatusLight,
  Text
} from '@react-spectrum/s2';
import LeaveIcon from '@react-spectrum/s2/icons/Leave';
import UserIcon from '@react-spectrum/s2/icons/User';
import UserAddIcon from '@react-spectrum/s2/icons/UserAdd';
import UserGroupIcon from '@react-spectrum/s2/icons/UserGroup';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {metaFont} from '../ui/meta' with {type: 'macro'};
import {ConversationAvatar} from '../ui/chat';
import {PersonAvatar} from '../ui/PersonAvatar';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useNavigate} from '@tanstack/react-router';
import {useState} from 'react';
import {SIDE_COLUMN} from '../app/frame';
import {PageHeading} from '../app/PageHeading';
import {chatApi, conversationMembersQuery} from '../lib/chat';
import {errorMessage} from '../lib/errors';
import {personHref} from '../lib/links';
import {notificationKeys} from '../lib/notifications';
import {roleLine} from '../lib/people';
import {useCurrentUser} from '../lib/session';
import {toast, tryAgain} from '../lib/toast';
import {useMediaQuery} from '../ui/useMediaQuery';
import {AddPeopleDialog, CHAT_FULL_HELP, isChatFull} from './AddPeopleDialog';
import {forgetConversation} from './chatCache';
import {conversationAvatar, conversationSubtitle, otherPerson} from './conversationItem';
import {WATCH_PRIORITY} from './presence';
import {usePresence, useWatchPresence} from './useChatPresence';

/*
 * The top of a conversation's page.
 * - S2 gap (S2 1.9.0): no page header pattern to take whole; composed of S2 parts instead.
 * - Composes: S2 `Breadcrumbs` (Chat › the conversation, the way back up, as the playbook's §4.5
 *   has for pages below a section root; below 1280px only, since from there the conversations sit
 *   beside it, under their own "Chat" heading, see ChatLayout), Beacon's `PageHeading` (S2 `Heading`), the list's
 *   `ConversationAvatar` (the other person's photo or initials; a group's first three members
 *   overlapping, with "+N" under them), S2 `ActionMenu`, `Dialog`, `AlertDialog` and `ListView`.
 *   Presence (Betelgeuse): in a one-to-one, the other person's avatar has the presence dot while
 *   they're active, and an S2 `StatusLight` (positive) says "Active now" beside the line under
 *   the title; People gives each person their avatar (with the dot) and "Active now" first in
 *   their details. The people shown are watched while they're shown.
 * - Tokens: `title-lg` for the title, Geist Mono 12/16 in `gray-700` for the line under it, gaps
 *   of 4, 8 and 12. The status light is S2's default size (M, 14px): at S it would be 12px in the
 *   sans, below Beacon's Geist Mono line.
 * - Behaviour: the title is the page's h1, focused after navigating; More actions is S2's menu
 *   button (arrow keys, Escape); dialogs trap and return focus (S2). "Active now" sits in a
 *   `role="status"` region that's always there, so screen readers hear it come (one change at a
 *   time in the header); the dot is decorative.
 * - Exit: an S2 page header.
 */
const header = style({display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0});

const row = style({display: 'flex', alignItems: 'center', gap: 12, minWidth: 0});

const titles = style({display: 'flex', flexDirection: 'column', flexGrow: 1, minWidth: 0});

// The line under the title and, beside it, "Active now", wrapping under it when there's no room.
const subtitleRow = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'baseline',
  columnGap: 8,
  minWidth: 0
});

const heading = style({font: 'title-lg', color: 'heading', margin: 0, overflowWrap: 'anywhere'});

// Metadata: Geist Mono at a fixed 12px.
const subtitle = style({
  margin: 0,
  ...metaFont(),
  color: 'gray-700'
});

type OpenDialog = 'people' | 'add-people' | 'leave' | null;

/**
 * The top of a conversation's page: the way back to Chat, who it's with (the page's heading), a
 * line about them, and More actions: View profile (one-to-ones), People, Add people (a group's
 * admins) and Leave conversation (groups).
 */
export function ConversationHeader({conversation}: {conversation: Conversation}) {
  const title = conversationTitle(conversation);
  const other = otherPerson(conversation);
  const line = conversationSubtitle(conversation);
  const [dialog, setDialog] = useState<OpenDialog>(null);
  // A full group chat has no room: Add people stays in the menu, disabled, saying why.
  const isFull = isChatFull(conversation);
  // From 1280px the conversations are beside this one (ChatLayout): they're the way back up.
  const isBesideList = useMediaQuery(SIDE_COLUMN, false);
  // A one-to-one's other person (an active account): watched, and marked while active.
  const isActive = usePresence();
  const watched = other?.active ? other.user.id : null;
  useWatchPresence(watched ? [watched] : [], WATCH_PRIORITY.conversation);
  const isOtherActive = watched !== null && isActive(watched);
  return (
    <div className={header}>
      {!isBesideList && (
        <nav aria-label="Breadcrumbs">
          <Breadcrumbs size="M">
            <Breadcrumb id="chat" href="/chat">
              Chat
            </Breadcrumb>
            <Breadcrumb id="conversation">{title}</Breadcrumb>
          </Breadcrumbs>
        </nav>
      )}
      <div className={row}>
        <ConversationAvatar
          name={title}
          {...conversationAvatar(conversation)}
          isActive={isOtherActive}
        />
        <div className={titles}>
          <PageHeading styles={heading}>{title}</PageHeading>
          <div className={subtitleRow}>
            {line && <p className={subtitle}>{line}</p>}
            {other && (
              <div role="status">
                {isOtherActive && <StatusLight variant="positive">Active now</StatusLight>}
              </div>
            )}
          </div>
        </div>
        <ActionMenu
          aria-label="More actions"
          align="end"
          disabledKeys={isFull ? ['add-people'] : undefined}
          onAction={key => {
            if (key === 'people' || key === 'add-people' || key === 'leave') setDialog(key);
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
          {conversation.kind === 'group' && conversation.viewer.canManageMembers ? (
            <MenuItem id="add-people" textValue="Add people">
              <UserAddIcon />
              <Text slot="label">Add people…</Text>
              {isFull && <Text slot="description">{CHAT_FULL_HELP}</Text>}
            </MenuItem>
          ) : null}
          {conversation.viewer.canLeave ? (
            <MenuItem id="leave" textValue="Leave conversation">
              <LeaveIcon />
              <Text slot="label">Leave conversation…</Text>
            </MenuItem>
          ) : null}
        </ActionMenu>
      </div>
      <DialogContainer onDismiss={() => setDialog(null)}>
        {dialog === 'people' && (
          <PeopleDialog conversation={conversation} close={() => setDialog(null)} />
        )}
        {dialog === 'add-people' && (
          <AddPeopleDialog conversation={conversation} close={() => setDialog(null)} />
        )}
        {dialog === 'leave' && <LeaveDialog conversation={conversation} />}
      </DialogContainer>
    </div>
  );
}

// A person's avatar in People: in the row's leading cell, as the chat list places its avatars
// (S2 1.9.0's ListView has no Avatar slot), decorative: the name beside it says who, and the
// details say "Active now".
const memberAvatar = style({
  gridArea: 'icon',
  gridRowEnd: 'span 2',
  alignSelf: 'center',
  display: 'flex',
  marginEnd: 12
});

/**
 * Everyone in a group, admins first, each linking to their profile, with their avatar; those
 * active now say so. S2's Dialog renders its
 * children more than once, so the query lives here, in the component that renders it.
 */
function PeopleDialog({conversation, close}: {conversation: Conversation; close: () => void}) {
  const readerId = useCurrentUser()?.id;
  const members = useQuery(conversationMembersQuery(conversation.id));
  const items = members.data?.items ?? [];
  // Everyone listed, while it's open (never the reader, nor someone deactivated).
  const isActive = usePresence();
  useWatchPresence(
    items.filter(member => member.active).map(member => member.user.id),
    WATCH_PRIORITY.conversation
  );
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
              const isMemberActive =
                member.active && member.user.id !== readerId && isActive(member.user.id);
              const details = [
                isMemberActive ? 'Active now' : null,
                member.role === 'admin' ? 'Admin' : null,
                member.active ? null : 'Deactivated',
                roleLine(member.user) || null,
                // Who added them and what they chose, which everyone in it can see.
                memberHistoryLine(member, readerId ?? '')
              ]
                .filter(Boolean)
                .join(' · ');
              return (
                <ListViewItem
                  id={member.user.id}
                  textValue={name}
                  href={personHref(member.user.id)}>
                  <span className={memberAvatar}>
                    <PersonAvatar
                      name={member.user.displayName}
                      id={member.user.id}
                      photo={member.user.photo}
                      isActive={isMemberActive}
                    />
                  </span>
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
    onError: error =>
      toast(
        'negative',
        `You couldn’t leave ${title}. ${errorMessage(error)}`,
        tryAgain(error, () => leave.mutate())
      )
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
