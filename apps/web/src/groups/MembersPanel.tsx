import type {Group, GroupMember, GroupRole, JoinRequest} from '@beacon/core';
import {
  ActionMenu,
  AlertDialog,
  Badge,
  Button,
  ButtonGroup,
  Content,
  ContextualHelpPopover,
  DialogContainer,
  Header,
  Heading,
  IllustratedMessage,
  InlineAlert,
  Link,
  MenuItem,
  MenuSection,
  ProgressCircle,
  SearchField,
  Text,
  UnavailableMenuItemTrigger
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';
import {PageSection} from '../app/PageLayout';
import {errorMessage} from '../lib/errors';
import {
  GROUP_ROLE_LABELS,
  groupKeys,
  groupsApi,
  joinRequestsQuery,
  memberRemoval,
  membersQuery
} from '../lib/groups';
import {personHref} from '../lib/links';
import {roleLine} from '../lib/people';
import {useCurrentUser} from '../lib/session';
import {toast, tryAgain} from '../lib/toast';
import {metadata} from '../posts/RelativeTime';
import {PersonAvatar} from '../ui/PersonAvatar';
import {AddMembersButton} from './AddMembersDialog';

/** Typing pauses this long before members are searched. */
const MEMBER_SEARCH_DELAY_MS = 300;

const list = style({
  listStyleType: 'none',
  margin: 0,
  padding: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: 4
});

const row = style({
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  paddingY: 8,
  borderBottomWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-100',
  borderTopWidth: 0,
  borderStartWidth: 0,
  borderEndWidth: 0
});

const who = style({display: 'flex', flexDirection: 'column', gap: 2, flexGrow: 1, minWidth: 0});

/**
 * Who's in the group. Admins and moderators also see requests to join and can add people; the
 * role and removal actions on each member follow `group.viewer` and the plan's rules table.
 */
export function MembersPanel({group}: {group: Group}) {
  return (
    <div className={style({display: 'flex', flexDirection: 'column', gap: 32})}>
      {group.viewer.canManageMembers && group.privacy !== 'open' && (
        <JoinRequests group={group} />
      )}
      <Members group={group} />
    </div>
  );
}

function JoinRequests({group}: {group: Group}) {
  const requests = useQuery(joinRequestsQuery(group.id));
  const heading = useRef<HTMLHeadingElement>(null);
  const items = requests.data?.items ?? [];
  return (
    <PageSection
      heading={items.length > 0 ? `Requests to join (${items.length})` : 'Requests to join'}
      headingRef={heading}>
      {requests.isPending ? (
        <ProgressCircle isIndeterminate aria-label="Loading requests to join" />
      ) : requests.isError ? (
        <InlineAlert variant="negative">
          <Heading>Requests couldn’t be loaded</Heading>
          <Content>
            {errorMessage(requests.error)}{' '}
            <Button variant="secondary" onPress={() => void requests.refetch()}>
              Try again
            </Button>
          </Content>
        </InlineAlert>
      ) : items.length === 0 ? (
        <p className={style({font: 'body', color: 'gray-700', margin: 0})}>
          No one is waiting to join.
        </p>
      ) : (
        <ul className={list} aria-label="Requests to join">
          {items.map(request => (
            <RequestRow
              key={request.id}
              group={group}
              request={request}
              onDecided={() => heading.current?.focus()}
            />
          ))}
        </ul>
      )}
    </PageSection>
  );
}

function RequestRow({
  group,
  request,
  onDecided
}: {
  group: Group;
  request: JoinRequest;
  onDecided: () => void;
}) {
  const queryClient = useQueryClient();
  const name = request.user.displayName;
  const decide = useMutation({
    mutationFn: (approve: boolean) =>
      approve
        ? groupsApi.approveRequest(group.id, request.id)
        : groupsApi.declineRequest(group.id, request.id),
    onSuccess: (_, approve) => {
      onDecided();
      toast(
        'positive',
        approve ? `${name} joined ${group.name}.` : `Request from ${name} declined.`
      );
      if (approve) {
        void queryClient.invalidateQueries({queryKey: groupKeys.members(group.id)});
        void queryClient.invalidateQueries({queryKey: groupKeys.detail(group.id)});
      }
    },
    onError: (error, approve) =>
      toast(
        'negative',
        `The request wasn’t handled. ${errorMessage(error, {
          not_found: 'It may have been cancelled, or handled by someone else.'
        })}`,
        tryAgain(error, () => decide.mutate(approve))
      ),
    onSettled: () => queryClient.invalidateQueries({queryKey: groupKeys.requests(group.id)})
  });
  return (
    <li className={row}>
      <PersonAvatar name={name} id={request.user.id} photo={request.user.photo} />
      <div className={who}>
        <Link href={personHref(request.user.id)} isStandalone isQuiet>
          {name}
        </Link>
        {roleLine(request.user) && <span className={metadata}>{roleLine(request.user)}</span>}
      </div>
      <ButtonGroup>
        <Button
          variant="secondary"
          fillStyle="outline"
          aria-label={`Decline ${name}`}
          isPending={decide.isPending && decide.variables === false}
          onPress={() => decide.mutate(false)}>
          Decline
        </Button>
        {/* Not accent: there's a pair of these for every request. */}
        <Button
          variant="secondary"
          aria-label={`Approve ${name}`}
          isPending={decide.isPending && decide.variables === true}
          onPress={() => decide.mutate(true)}>
          Approve
        </Button>
      </ButtonGroup>
    </li>
  );
}

function Members({group}: {group: Group}) {
  const me = useCurrentUser();
  const heading = useRef<HTMLHeadingElement>(null);
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQ(text.trim()), MEMBER_SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text]);

  const members = useInfiniteQuery(membersQuery(group.id, q));
  const items = members.data?.pages.flatMap(page => page.items) ?? [];

  return (
    <PageSection
      heading="Members"
      description={
        group.isCompany ? 'Everyone in the organisation is in this group.' : undefined
      }
      headingRef={heading}>
      <div
        className={style({display: 'flex', flexWrap: 'wrap', alignItems: 'end', gap: 16})}>
        <SearchField
          label="Search members"
          value={text}
          onChange={setText}
          onSubmit={value => setQ(value.trim())}
          styles={style({flexGrow: 1, maxWidth: 480})}
        />
        {group.viewer.canManageMembers && !group.isCompany && <AddMembersButton group={group} />}
      </div>
      {members.isPending ? (
        <ProgressCircle isIndeterminate aria-label="Loading members" />
      ) : members.isError && items.length === 0 ? (
        <IllustratedMessage>
          <Heading>Members couldn’t be loaded</Heading>
          <Content>{errorMessage(members.error)}</Content>
          <ButtonGroup>
            <Button variant="secondary" onPress={() => void members.refetch()}>
              Try again
            </Button>
          </ButtonGroup>
        </IllustratedMessage>
      ) : items.length === 0 ? (
        <p className={style({font: 'body', color: 'gray-700', margin: 0})}>
          {q ? `No members match “${q}”.` : 'No one is in this group yet.'}
        </p>
      ) : (
        <ul className={list} aria-label={q ? `Members matching “${q}”` : 'Members'}>
          {items.map(member => (
            <MemberRow
              key={member.user.id}
              group={group}
              member={member}
              isMe={member.user.id === me?.id}
              onRemoved={() => heading.current?.focus()}
            />
          ))}
        </ul>
      )}
      {members.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            isPending={members.isFetchingNextPage}
            onPress={() => void members.fetchNextPage()}>
            Show more members
          </Button>
        </div>
      )}
      {members.isFetchNextPageError && (
        <InlineAlert variant="negative">
          <Content>{`More members couldn’t be loaded. ${errorMessage(members.error)}`}</Content>
        </InlineAlert>
      )}
    </PageSection>
  );
}

const ROLES: GroupRole[] = ['admin', 'moderator', 'member'];

function MemberRow({
  group,
  member,
  isMe,
  onRemoved
}: {
  group: Group;
  member: GroupMember;
  isMe: boolean;
  onRemoved: () => void;
}) {
  const queryClient = useQueryClient();
  const me = useCurrentUser();
  const [confirmingRemoval, setConfirmingRemoval] = useState(false);
  const name = member.user.displayName;

  const refresh = () => {
    void queryClient.invalidateQueries({queryKey: groupKeys.members(group.id)});
    void queryClient.invalidateQueries({queryKey: groupKeys.detail(group.id)});
  };

  const changeRole = useMutation({
    mutationFn: (role: GroupRole) => groupsApi.changeRole(group.id, member.user.id, {role}),
    onSuccess: updated => {
      const role = GROUP_ROLE_LABELS[updated.role].toLowerCase();
      const subject = isMe ? 'You’re' : `${name} is`;
      toast('positive', `${subject} now ${articleFor(updated.role)} ${role}.`);
      // Changing your own role changes what you can do here.
      if (isMe) void queryClient.invalidateQueries({queryKey: groupKeys.detail(group.id)});
    },
    onError: (error, role) =>
      toast(
        'negative',
        `The role wasn’t changed. ${errorMessage(error, {
          last_admin: 'A group needs at least one admin. Make someone else an admin first.',
          company_group: 'Roles in the company group follow organisation roles.'
        })}`,
        tryAgain(error, () => changeRole.mutate(role))
      ),
    onSettled: refresh
  });

  const remove = useMutation({
    mutationFn: () => groupsApi.removeMember(group.id, member.user.id),
    onSuccess: () => {
      onRemoved();
      toast('positive', `${name} removed from ${group.name}.`);
    },
    onError: error =>
      toast(
        'negative',
        `${name} wasn’t removed. ${errorMessage(error, {
          last_admin: 'A group needs at least one admin. Make someone else an admin first.',
          company_group: 'Everyone stays in the company group.',
          required_group: 'The organisation requires them to be in it.'
        })}`,
        tryAgain(error, () => remove.mutate())
      ),
    onSettled: refresh
  });

  const canChangeRole = group.viewer.canChangeRoles && !group.isCompany;
  // Someone required is offered as unavailable, with why, to those who could otherwise remove them.
  const removal = memberRemoval({group, member, viewerId: me?.id});
  const canRemove = removal !== 'none';

  return (
    <li className={row}>
      <PersonAvatar name={name} id={member.user.id} photo={member.user.photo} />
      <div className={who}>
        <Link href={personHref(member.user.id)} isStandalone isQuiet>
          {isMe ? `${name} (you)` : name}
        </Link>
        {roleLine(member.user) && <span className={metadata}>{roleLine(member.user)}</span>}
      </div>
      {member.isRequired === true && (
        <Badge variant="neutral" size="S">
          Required
        </Badge>
      )}
      {member.role !== 'member' && (
        <span className={metadata}>{GROUP_ROLE_LABELS[member.role]}</span>
      )}
      {(canChangeRole || canRemove) && (
        <ActionMenu
          isQuiet
          aria-label={`Actions for ${name}`}
          onAction={key => {
            if (key === 'remove') setConfirmingRemoval(true);
            else changeRole.mutate(key as GroupRole);
          }}>
          {[
            canChangeRole && (
              <MenuSection key="roles">
                <Header>
                  <Heading>Role</Heading>
                </Header>
                {ROLES.filter(role => role !== member.role).map(role => (
                  <MenuItem key={role} id={role} textValue={`Make ${GROUP_ROLE_LABELS[role]}`}>
                    <Text slot="label">{`Make ${GROUP_ROLE_LABELS[role].toLowerCase()}`}</Text>
                  </MenuItem>
                ))}
              </MenuSection>
            ),
            canRemove && (
              <MenuSection key="remove">
                {removal === 'required' ? (
                  <UnavailableMenuItemTrigger isUnavailable>
                    <MenuItem id="remove" textValue="Remove from group">
                      <Text slot="label">Remove from group…</Text>
                    </MenuItem>
                    <ContextualHelpPopover>
                      <Heading>Required member</Heading>
                      <Content>
                        {`The organisation requires ${name} to be in ${group.name}. An owner or ` +
                          `admin can stop requiring it.`}
                      </Content>
                    </ContextualHelpPopover>
                  </UnavailableMenuItemTrigger>
                ) : (
                  <MenuItem id="remove" textValue="Remove from group">
                    <Text slot="label">Remove from group…</Text>
                  </MenuItem>
                )}
              </MenuSection>
            )
          ].filter(Boolean)}
        </ActionMenu>
      )}
      <DialogContainer onDismiss={() => setConfirmingRemoval(false)}>
        {confirmingRemoval && (
          <AlertDialog
            title={`Remove ${name}?`}
            variant="destructive"
            primaryActionLabel="Remove"
            cancelLabel="Cancel"
            onPrimaryAction={() => remove.mutate()}>
            {group.privacy === 'open'
              ? `${name} will leave ${group.name}. They can join again at any time.`
              : `${name} will leave ${group.name} and stop seeing its posts.`}
          </AlertDialog>
        )}
      </DialogContainer>
    </li>
  );
}

function articleFor(role: GroupRole): string {
  return role === 'admin' ? 'an' : 'a';
}
