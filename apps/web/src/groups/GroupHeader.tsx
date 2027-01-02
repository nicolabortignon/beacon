import type {Group} from '@beacon/core';
import {
  ActionMenu,
  AlertDialog,
  Button,
  Content,
  ContextualHelpPopover,
  DialogContainer,
  Heading,
  InlineAlert,
  MenuItem,
  Text,
  UnavailableMenuItemTrigger
} from '@react-spectrum/s2';
import ArchiveIcon from '@react-spectrum/s2/icons/Archive';
import LeaveIcon from '@react-spectrum/s2/icons/Leave';
import SettingsIcon from '@react-spectrum/s2/icons/Settings';
import {iconStyle, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';
import {PageHeading} from '../app/PageHeading';
import {errorMessage} from '../lib/errors';
import {plural} from '../lib/format';
import {groupKeys, groupsApi, storeGroup} from '../lib/groups';
import {feedKey, forgetGroupPosts} from '../lib/posts';
import {isAdminRole, useCurrentUser} from '../lib/session';
import {toast, tryAgain} from '../lib/toast';
import {metadata} from '../posts/RelativeTime';
import {measure} from '../ui/layout' with {type: 'macro'};
import {GroupSettingsDialog} from './GroupDialogs';
import {PRIVACY_LABELS, PrivacyIcon} from './privacy';

const header = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'start',
  justifyContent: 'space-between',
  gap: 16
});

const heading = style({font: 'heading-xl', color: 'heading', margin: 0});

const facts = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 8,
  marginTop: 8
});

const actions = style({display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8});

type OpenDialog = 'settings' | 'archive' | 'unarchive' | 'leave' | 'join';

/**
 * The top of a group's page: its name, privacy and size, and what the reader can do there. Every
 * action shown comes from the server's `group.viewer` flags. Organisation owners and admins read
 * every group without joining (Peacock) and may join closed and secret groups without asking, so
 * for them Join replaces Ask to join, and it shows beside a request they made before. Outside a
 * closed or secret group, a notice under the header tells them they're reading it as an owner or
 * admin, and what joining is for; joining a secret group is confirmed first, since its members
 * are told and it's recorded. A member the organisation requires to be in the group
 * (`viewer.isRequired`) sees Leave as unavailable, with why, rather than not at all.
 */
export function GroupHeader({group}: {group: Group}) {
  const queryClient = useQueryClient();
  const me = useCurrentUser();
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const {viewer} = group;
  // Owners and admins read every group, in it or not: leaving only takes it out of their feed,
  // and they can join again at any time.
  const readsEveryGroup = isAdminRole(me?.orgRole);
  // Reading a closed or secret group they aren't in, which members of the organisation can't.
  const readsAsOrgAdmin =
    readsEveryGroup && group.viewerRole === null && group.privacy !== 'open';

  /** After joining or leaving: the group's posts, members and feeds look different now. */
  function refreshMembership() {
    void queryClient.invalidateQueries({queryKey: groupKeys.detail(group.id)});
    void queryClient.invalidateQueries({queryKey: groupKeys.mine});
    void queryClient.invalidateQueries({queryKey: groupKeys.members(group.id)});
    void queryClient.invalidateQueries({queryKey: feedKey({kind: 'group', groupId: group.id})});
    void queryClient.invalidateQueries({queryKey: feedKey({kind: 'home'})});
  }

  const join = useMutation({
    mutationFn: () => groupsApi.join(group.id),
    onSuccess: ({group: updated, request}) => {
      storeGroup(queryClient, updated);
      refreshMembership();
      toast(
        'positive',
        request
          ? `Request sent. An admin or moderator of ${group.name} will review it.`
          : `You joined ${group.name}.`
      );
    },
    onError: error => {
      const what = viewer.canRequest ? 'Your request wasn’t sent' : 'You didn’t join';
      const why = errorMessage(error, {group_archived: 'The group has been archived.'});
      toast('negative', `${what}. ${why}`, tryAgain(error, () => join.mutate()));
    }
  });

  /** Join, or, for a secret group (only owners and admins may join one), confirm it first. */
  function startJoining() {
    if (group.privacy === 'secret') setDialog('join');
    else join.mutate();
  }

  const cancelRequest = useMutation({
    mutationFn: () => groupsApi.cancelJoinRequest(group.id),
    onSuccess: () => {
      refreshMembership();
      toast('positive', 'Request cancelled.');
    },
    onError: error =>
      toast(
        'negative',
        `The request wasn’t cancelled. ${errorMessage(error)}`,
        tryAgain(error, () => cancelRequest.mutate())
      )
  });

  const leave = useMutation({
    mutationFn: () => groupsApi.removeMember(group.id, me?.id ?? ''),
    onSuccess: () => {
      // Members-only posts mustn't stay on screen, here or in other feeds, unless the reader
      // reads every group.
      forgetGroupPosts(queryClient, group.id, {
        stillReadable: group.privacy === 'open' || readsEveryGroup
      });
      refreshMembership();
      toast('positive', `You left ${group.name}.`);
    },
    onError: error =>
      toast(
        'negative',
        `You didn’t leave the group. ${errorMessage(error, {
          last_admin: 'You’re its only admin: make someone else an admin first.',
          company_group: 'Everyone stays in the company group.',
          required_group: 'Your organisation requires you to be in it.'
        })}`,
        tryAgain(error, () => leave.mutate())
      )
  });

  const archive = useMutation({
    mutationFn: (archived: boolean) =>
      archived ? groupsApi.archive(group.id) : groupsApi.unarchive(group.id),
    onSuccess: updated => {
      storeGroup(queryClient, updated);
      toast('positive', `${group.name} ${updated.archivedAt ? 'archived' : 'unarchived'}.`);
    },
    onError: (error, archived) => {
      const what = archived ? 'The group wasn’t archived' : 'The group wasn’t unarchived';
      const why = errorMessage(error, {
        company_group: 'The company group can’t be archived.',
        required_group:
          'It’s required by your organisation. An owner or admin has to stop requiring it first.'
      });
      toast('negative', `${what}. ${why}`, tryAgain(error, () => archive.mutate(archived)));
    }
  });

  const menuItems = [
    viewer.canEdit && (
      <MenuItem key="settings" id="settings" textValue="Group settings">
        <SettingsIcon />
        <Text slot="label">Group settings…</Text>
      </MenuItem>
    ),
    viewer.canArchive && (
      <MenuItem
        key="archive"
        id={group.archivedAt ? 'unarchive' : 'archive'}
        textValue={group.archivedAt ? 'Unarchive group' : 'Archive group'}>
        <ArchiveIcon />
        <Text slot="label">{group.archivedAt ? 'Unarchive group…' : 'Archive group…'}</Text>
      </MenuItem>
    ),
    viewer.canLeave ? (
      <MenuItem key="leave" id="leave" textValue="Leave group">
        <LeaveIcon />
        <Text slot="label">Leave group…</Text>
      </MenuItem>
    ) : (
      viewer.isRequired &&
      group.viewerRole !== null && (
        <UnavailableMenuItemTrigger key="leave" isUnavailable>
          <MenuItem id="leave" textValue="Leave group">
            <LeaveIcon />
            <Text slot="label">Leave group…</Text>
          </MenuItem>
          <ContextualHelpPopover>
            <Heading>Required group</Heading>
            <Content>
              {`Your organisation requires you to be in ${group.name}. You can leave once an ` +
                `owner or admin stops requiring it.`}
            </Content>
          </ContextualHelpPopover>
        </UnavailableMenuItemTrigger>
      )
    )
  ].filter(Boolean);

  return (
    <>
      <div className={header}>
        <div className={style({minWidth: 0})}>
          <PageHeading styles={heading}>{group.name}</PageHeading>
          <div className={facts}>
            <span className={`${metadata} ${style({display: 'inline-flex', gap: 4})}`}>
              <PrivacyIcon
                privacy={group.privacy}
                styles={iconStyle({size: 'XS', color: 'neutral'})}
              />
              {`${PRIVACY_LABELS[group.privacy]} group`}
            </span>
            <span aria-hidden="true" className={metadata}>
              ·
            </span>
            <span className={metadata}>{plural(group.memberCount, 'member', 'members')}</span>
            {group.archivedAt && (
              <>
                <span aria-hidden="true" className={metadata}>
                  ·
                </span>
                <span className={metadata}>Archived</span>
              </>
            )}
          </div>
        </div>
        <div className={actions}>
          {viewer.pendingRequest && (
            <>
              <span className={metadata}>Request sent</span>
              <Button
                variant="secondary"
                isPending={cancelRequest.isPending}
                onPress={() => cancelRequest.mutate()}>
                Cancel request
              </Button>
            </>
          )}
          {viewer.canJoin && (
            <Button variant="accent" isPending={join.isPending} onPress={startJoining}>
              Join group
            </Button>
          )}
          {!viewer.pendingRequest && viewer.canRequest && (
            <Button variant="accent" isPending={join.isPending} onPress={() => join.mutate()}>
              Ask to join
            </Button>
          )}
          {menuItems.length > 0 && (
            <ActionMenu
              aria-label="More group actions"
              onAction={key => setDialog(key as OpenDialog)}>
              {menuItems}
            </ActionMenu>
          )}
        </div>
      </div>
      {group.archivedAt && (
        // Across a page that takes the whole width, its sentences keep a readable length.
        <div className={style({...measure()})}>
          <InlineAlert variant="neutral">
            <Heading>This group is archived</Heading>
            <Content>
              Its posts can still be read, but nobody can post, join or ask to join.
              {viewer.canArchive ? ' You can unarchive it from More group actions.' : ''}
            </Content>
          </InlineAlert>
        </div>
      )}
      {readsAsOrgAdmin && (
        <OutsiderNotice group={group} isJoining={join.isPending} onJoin={startJoining} />
      )}
      <DialogContainer onDismiss={() => setDialog(null)}>
        {dialog === 'settings' ? (
          <GroupSettingsDialog group={group} close={() => setDialog(null)} />
        ) : dialog === 'leave' ? (
          <AlertDialog
            title={`Leave ${group.name}?`}
            variant="destructive"
            primaryActionLabel="Leave"
            cancelLabel="Cancel"
            onPrimaryAction={() => leave.mutate()}>
            {group.privacy === 'open'
              ? 'Its posts will stop appearing in your feed. You can join again at any time.'
              : readsEveryGroup
                ? 'Its posts will stop appearing in your feed. As an owner or admin you can ' +
                  'still open it and join again at any time.'
                : group.privacy === 'secret'
                  ? 'You’ll stop seeing it. To come back, someone will need to add you.'
                  : 'You’ll stop seeing its posts. To come back, ask to join or be added again.'}
          </AlertDialog>
        ) : dialog === 'join' ? (
          <AlertDialog
            title={`Join ${group.name}?`}
            variant="confirmation"
            primaryActionLabel="Join"
            cancelLabel="Cancel"
            onPrimaryAction={() => join.mutate()}>
            {`${group.name} is a secret group. Its members will be told you joined, and it’s ` +
              'recorded in the audit log.'}
          </AlertDialog>
        ) : dialog === 'archive' ? (
          <AlertDialog
            title={`Archive ${group.name}?`}
            variant="confirmation"
            primaryActionLabel="Archive"
            cancelLabel="Cancel"
            onPrimaryAction={() => archive.mutate(true)}>
            Members can still read its posts, but nobody can post, join or ask to join until
            it’s unarchived.
          </AlertDialog>
        ) : dialog === 'unarchive' ? (
          <AlertDialog
            title={`Unarchive ${group.name}?`}
            variant="confirmation"
            primaryActionLabel="Unarchive"
            cancelLabel="Cancel"
            onPrimaryAction={() => archive.mutate(false)}>
            Members will be able to post again, and people can join or ask to join as before.
          </AlertDialog>
        ) : null}
      </DialogContainer>
    </>
  );
}

/**
 * For an organisation owner or admin outside a closed or secret group, which they read as its
 * members do (Peacock): that they aren't in it, and that taking part needs joining, with Join
 * (which, for a secret group, the header's confirmation follows). Nobody can join an archived
 * group, so there it only says they're reading. In reading order under the header, at a
 * readable length.
 */
function OutsiderNotice({
  group,
  isJoining,
  onJoin
}: {
  group: Group;
  isJoining: boolean;
  onJoin: () => void;
}) {
  const {canJoin} = group.viewer;
  const joining = canJoin
    ? ' Join to post, comment, react or vote.' +
      (group.privacy === 'secret' ? ' Its members will be told.' : '')
    : '';
  return (
    <div className={style({...measure()})}>
      <InlineAlert variant="neutral">
        <Heading>{`You’re not in ${group.name}`}</Heading>
        <Content>
          {`As an organisation owner or admin you can read it.${joining}`}
          {canJoin && (
            <>
              {' '}
              <Button variant="secondary" isPending={isJoining} onPress={onJoin}>
                Join group
              </Button>
            </>
          )}
        </Content>
      </InlineAlert>
    </div>
  );
}
