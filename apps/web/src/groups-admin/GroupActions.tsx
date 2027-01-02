import {
  type AdminGroup,
  confirmsGroupName,
  type GroupMember,
  type GroupPrivacy
} from '@beacon/core';
import {
  ActionMenu,
  AlertDialog,
  Button,
  ButtonGroup,
  ComboBox,
  ComboBoxItem,
  Content,
  Dialog,
  DialogContainer,
  Heading,
  InlineAlert,
  MenuItem,
  Radio,
  RadioGroup,
  Text,
  TextField
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {queryOptions, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {type Key, useEffect, useState} from 'react';
import {PRIVACY_DESCRIPTIONS, PRIVACY_LABELS} from '../groups/privacy';
import {errorMessage} from '../lib/errors';
import {groupKeys, groupsApi} from '../lib/groups';
import {
  ADMIN_GROUPS_KEY,
  type GroupAction,
  groupActions,
  groupLabel,
  groupsAdminApi,
  hiddenCreated,
  PRIVACIES,
  refusal
} from '../lib/groupsAdmin';
import {toast, tryAgain} from '../lib/toast';
import {RequirementDialog, StopRequiring} from './RequirementDialog';

const MENU_LABELS: Record<GroupAction, string> = {
  'appoint-admin': 'Appoint an admin…',
  'change-privacy': 'Change privacy…',
  require: 'Make required…',
  'edit-requirement': 'Edit requirement…',
  'stop-requiring': 'Stop requiring…',
  archive: 'Archive…',
  unarchive: 'Unarchive…',
  delete: 'Delete…',
  restore: 'Restore…'
};

/** Typing pauses this long before the group's members are searched. */
const MEMBER_SEARCH_DELAY_MS = 300;

const PRIVACY_WIDENING = 'This group has posts now, so it can only become more private.';
const COMPANY_GROUP = 'The company group’s admins and privacy follow the organisation.';
const COMPANY_GROUP_DELETE = 'The company group can’t be deleted.';

const body = style({font: 'body', color: 'body', margin: 0});
const stack = style({display: 'flex', flexDirection: 'column', gap: 16});

/**
 * A group's actions in the console: a menu of what the reader may do to it (`groupActions`, from
 * the server's `viewer`), each opening its dialog. `onSettled` runs once a change is done or has
 * failed and the list has been asked to refresh, so the page can move focus if the row went away.
 */
export function GroupActions({group, onSettled}: {group: AdminGroup; onSettled: () => void}) {
  const [open, setOpen] = useState<GroupAction | null>(null);
  const actions = groupActions(group);
  if (actions.length === 0) return null;
  const close = () => setOpen(null);
  const label = group.isHidden
    ? `Actions for the secret group created ${hiddenCreated(group)}`
    : `Actions for ${groupLabel(group)}`;
  return (
    <>
      <ActionMenu isQuiet aria-label={label} onAction={(key: Key) => setOpen(key as GroupAction)}>
        {actions.map(action => (
          <MenuItem key={action} id={action} textValue={MENU_LABELS[action].replace('…', '')}>
            <Text slot="label">{MENU_LABELS[action]}</Text>
          </MenuItem>
        ))}
      </ActionMenu>
      <DialogContainer onDismiss={close}>
        {open === 'appoint-admin' &&
          (group.isHidden ? (
            <AppointInHidden group={group} onSettled={onSettled} />
          ) : (
            <AppointAdmin group={group} onDone={close} onSettled={onSettled} />
          ))}
        {open === 'change-privacy' && (
          <ChangePrivacy group={group} onDone={close} onSettled={onSettled} />
        )}
        {(open === 'archive' || open === 'unarchive') && (
          <Archive group={group} archive={open === 'archive'} onSettled={onSettled} />
        )}
        {(open === 'require' || open === 'edit-requirement') && (
          <RequirementDialog group={group} onDone={close} onSettled={onSettled} />
        )}
        {open === 'stop-requiring' && <StopRequiring group={group} onSettled={onSettled} />}
        {open === 'delete' && <DeleteGroup group={group} onSettled={onSettled} />}
        {open === 'restore' && <RestoreGroup group={group} onSettled={onSettled} />}
      </DialogContainer>
    </>
  );
}

/**
 * Refreshes the console's list, and the group pages, which a change shows on, then runs
 * `onSettled`.
 */
function useRefresh(onSettled: () => void) {
  const queryClient = useQueryClient();
  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({queryKey: ADMIN_GROUPS_KEY}),
      queryClient.invalidateQueries({queryKey: groupKeys.all})
    ]);
    onSettled();
  };
}

/** A failure to show in a dialog; `id` changes each time, so the alert takes focus again. */
interface Failure {
  id: number;
  message: string;
}

function useFailure() {
  const [failure, setFailure] = useState<Failure | null>(null);
  const fail = (message: string) =>
    setFailure(previous => ({id: (previous?.id ?? 0) + 1, message}));
  return [failure, fail] as const;
}

function FailureAlert({failure}: {failure: Failure | null}) {
  if (!failure) return null;
  return (
    <InlineAlert key={failure.id} variant="negative" autoFocus>
      <Content>{failure.message}</Content>
    </InlineAlert>
  );
}

/** The first members of group `id` matching `q` who could be made its admin: not admins yet. */
function candidatesQuery(id: string, q: string) {
  return queryOptions({
    queryKey: [...groupKeys.members(id), 'candidates', q],
    queryFn: ({signal}) => groupsApi.members(id, {q: q || undefined, limit: 50}, signal),
    select: page => ({
      members: page.items.filter(member => member.role !== 'admin'),
      hasMore: page.nextCursor !== null
    })
  });
}

/** Appointing a member the reader picks, in a group they can see. */
function AppointAdmin({
  group,
  onDone,
  onSettled
}: {
  group: AdminGroup;
  onDone: () => void;
  onSettled: () => void;
}) {
  const name = groupLabel(group);
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<GroupMember | null>(null);
  const [isMissing, setMissing] = useState(false);
  const [failure, fail] = useFailure();
  const refresh = useRefresh(onSettled);

  // Searching waits for a pause in typing. The chosen name lists everyone again.
  useEffect(() => {
    const next = text.trim() === picked?.user.displayName ? '' : text.trim();
    if (next === q) return;
    const timer = setTimeout(() => setQ(next), MEMBER_SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text, picked, q]);
  const candidates = useQuery(candidatesQuery(group.id, q));
  const options = candidates.data?.members ?? [];
  // Before any search: nobody who isn't an admin already, and no more to look through.
  const isNobody =
    q === '' && candidates.isSuccess && options.length === 0 && !candidates.data.hasMore;
  // A search, or the first page of a big group, found only admins: the field says so.
  const foundOnlyAdmins = !isNobody && candidates.isSuccess && options.length === 0;
  const description = foundOnlyAdmins
    ? q
      ? `No members who aren’t admins already match “${q}”.`
      : 'The first members listed are all admins. Search for the member to appoint.'
    : 'Someone in the group. Admins change its settings and manage its members.';

  const appoint = useMutation({
    mutationFn: (member: GroupMember) => groupsAdminApi.appointAdmin(group.id, member.user.id),
    onSuccess: (_, member) => {
      toast('positive', `${member.user.displayName} is now an admin of ${name}`);
      onDone();
    },
    onError: error => fail(refusal(error, {company_group: COMPANY_GROUP})),
    onSettled: refresh
  });

  return (
    <Dialog>
      <Heading slot="title">{`Appoint an admin for ${name}`}</Heading>
      <Content>
        <div className={stack}>
          <FailureAlert failure={failure} />
          {isNobody ? (
            <p className={body}>
              {group.memberCount === 0
                ? `Nobody active is left in ${name}. To run it yourself, join it from its page, then appoint yourself here. Or archive it.`
                : `Everyone in ${name} is an admin already.`}
            </p>
          ) : (
            <ComboBox
              label="Member"
              description={description}
              items={options}
              inputValue={text}
              onInputChange={next => {
                setText(next);
                if (picked && next !== picked.user.displayName) setPicked(null);
              }}
              selectedKey={picked?.user.id ?? null}
              onSelectionChange={key => {
                const member = options.find(candidate => candidate.user.id === key);
                if (!member) return;
                setPicked(member);
                setMissing(false);
                setText(member.user.displayName);
              }}
              isInvalid={isMissing}
              errorMessage="Choose a member to appoint."
              loadingState={candidates.isFetching ? 'filtering' : 'idle'}>
              {member => (
                <ComboBoxItem id={member.user.id} textValue={member.user.displayName}>
                  <Text slot="label">{member.user.displayName}</Text>
                  <Text slot="description">
                    {member.role === 'moderator' ? 'Moderator' : 'Member'}
                  </Text>
                </ComboBoxItem>
              )}
            </ComboBox>
          )}
        </div>
      </Content>
      <ButtonGroup>
        <Button variant="secondary" onPress={onDone}>
          {isNobody ? 'Close' : 'Cancel'}
        </Button>
        {!isNobody && (
          <Button
            variant="accent"
            isPending={appoint.isPending}
            onPress={() => (picked ? appoint.mutate(picked) : setMissing(true))}>
            Appoint admin
          </Button>
        )}
      </ButtonGroup>
    </Dialog>
  );
}

/**
 * Appointing an admin in a secret group the reader isn't in: they can't see who's there, so
 * Beacon picks the member there longest.
 */
function AppointInHidden({group, onSettled}: {group: AdminGroup; onSettled: () => void}) {
  const refresh = useRefresh(onSettled);
  const appoint = useMutation({
    mutationFn: () => groupsAdminApi.appointAdmin(group.id),
    onSuccess: () => toast('positive', 'An admin was appointed'),
    onError: error =>
      toast(
        'negative',
        `No admin was appointed. ${refusal(error)}`,
        tryAgain(error, () => appoint.mutate())
      ),
    onSettled: refresh
  });
  return (
    <AlertDialog
      title="Appoint an admin for this secret group?"
      variant="confirmation"
      primaryActionLabel="Appoint admin"
      cancelLabel="Cancel"
      onPrimaryAction={() => appoint.mutate()}>
      {`You’re not in it, so you can’t see who is. Beacon makes the member who has been in it ` +
        `longest an admin, a moderator if it has one. The audit log records who.`}
    </AlertDialog>
  );
}

/** Choosing a group's privacy, among those it may move to. */
function ChangePrivacy({
  group,
  onDone,
  onSettled
}: {
  group: AdminGroup;
  onDone: () => void;
  onSettled: () => void;
}) {
  const name = groupLabel(group);
  const [privacy, setPrivacy] = useState<GroupPrivacy>(group.privacy);
  const [failure, fail] = useFailure();
  const refresh = useRefresh(onSettled);
  const allowed = new Set<GroupPrivacy>([group.privacy, ...group.viewer.privacyOptions]);
  // The only reason a group can't move to a privacy the menu offered it for: its posts.
  const isNarrowed = PRIVACIES.some(option => !allowed.has(option));
  const goesSecret = privacy === 'secret' && group.privacy !== 'secret';
  const change = useMutation({
    mutationFn: (to: GroupPrivacy) => groupsAdminApi.changePrivacy(group.id, to),
    onSuccess: changed => {
      toast('positive', `${name} is now ${PRIVACY_LABELS[changed.privacy].toLowerCase()}`);
      onDone();
    },
    onError: error =>
      fail(refusal(error, {privacy_widening: PRIVACY_WIDENING, company_group: COMPANY_GROUP})),
    onSettled: refresh
  });
  return (
    <Dialog>
      <Heading slot="title">{`Change ${name}’s privacy`}</Heading>
      <Content>
        <div className={stack}>
          <FailureAlert failure={failure} />
          <RadioGroup
            label="Privacy"
            value={privacy}
            onChange={value => setPrivacy(value as GroupPrivacy)}
            description={
              isNarrowed
                ? 'This group has posts, so it can only become more private: they were written for a smaller audience.'
                : undefined
            }>
            {PRIVACIES.map(option => (
              <Radio key={option} value={option} isDisabled={!allowed.has(option)}>
                {`${PRIVACY_LABELS[option]}: ${PRIVACY_DESCRIPTIONS[option]}`}
              </Radio>
            ))}
          </RadioGroup>
          {goesSecret && group.viewerRole === null && (
            <InlineAlert variant="notice">
              <Heading>{`You’re not in ${name}`}</Heading>
              <Content>
                Once it’s secret, you won’t see its name or posts any more, here or anywhere.
              </Content>
            </InlineAlert>
          )}
          {goesSecret && (
            <p className={body}>Its pending requests to join are cancelled.</p>
          )}
        </div>
      </Content>
      <ButtonGroup>
        <Button variant="secondary" onPress={onDone}>
          Cancel
        </Button>
        <Button
          variant="accent"
          isPending={change.isPending}
          onPress={() => (privacy === group.privacy ? onDone() : change.mutate(privacy))}>
          Change privacy
        </Button>
      </ButtonGroup>
    </Dialog>
  );
}

/** Archiving or unarchiving, with the group page's confirmations. */
function Archive({
  group,
  archive,
  onSettled
}: {
  group: AdminGroup;
  archive: boolean;
  onSettled: () => void;
}) {
  const name = groupLabel(group);
  const refresh = useRefresh(onSettled);
  const change = useMutation({
    mutationFn: () => (archive ? groupsApi.archive(group.id) : groupsApi.unarchive(group.id)),
    onSuccess: () => toast('positive', `${name} ${archive ? 'archived' : 'unarchived'}`),
    onError: error =>
      toast(
        'negative',
        `${name} wasn’t ${archive ? 'archived' : 'unarchived'}. ${errorMessage(error, {
          company_group: 'The company group can’t be archived.'
        })}`,
        tryAgain(error, () => change.mutate())
      ),
    onSettled: refresh
  });
  return archive ? (
    <AlertDialog
      title={`Archive ${name}?`}
      variant="confirmation"
      primaryActionLabel="Archive"
      cancelLabel="Cancel"
      onPrimaryAction={() => change.mutate()}>
      Members can still read its posts, but nobody can post, join or ask to join until it’s
      unarchived.
    </AlertDialog>
  ) : (
    <AlertDialog
      title={`Unarchive ${name}?`}
      variant="confirmation"
      primaryActionLabel="Unarchive"
      cancelLabel="Cancel"
      onPrimaryAction={() => change.mutate()}>
      Members will be able to post again, and people can join or ask to join as before.
    </AlertDialog>
  );
}

/**
 * Deleting a group, once the reader has typed its name (compared as the server compares it:
 * trimmed, in NFC, ignoring case). Deleting is soft: it can be restored from the Deleted filter.
 */
function DeleteGroup({group, onSettled}: {group: AdminGroup; onSettled: () => void}) {
  const name = groupLabel(group);
  const [typed, setTyped] = useState('');
  const refresh = useRefresh(onSettled);
  const remove = useMutation({
    mutationFn: (confirmName: string) => groupsAdminApi.deleteGroup(group.id, confirmName),
    onSuccess: () => toast('positive', `${name} deleted`),
    onError: (error, confirmName) =>
      toast(
        'negative',
        `${name} wasn’t deleted. ${refusal(error, {company_group: COMPANY_GROUP_DELETE})}`,
        tryAgain(error, () => remove.mutate(confirmName))
      ),
    onSettled: refresh
  });
  return (
    <AlertDialog
      title={`Delete ${name}?`}
      variant="destructive"
      primaryActionLabel="Delete"
      cancelLabel="Cancel"
      isPrimaryActionDisabled={!confirmsGroupName(typed, group.name ?? '')}
      onPrimaryAction={() => remove.mutate(typed)}>
      <div className={stack}>
        <p className={body}>
          Nobody will see it, its posts or its members any more, anywhere in Beacon. You can
          restore it from Admin › Groups.
        </p>
        {/* Focused, so keyboard users type straight away; the label and description say what. */}
        <TextField
          autoFocus
          label="Type the group’s name to confirm"
          description={`Type “${name}”.`}
          value={typed}
          onChange={setTyped}
        />
      </div>
    </AlertDialog>
  );
}

/**
 * Restoring a deleted group, as it was. A deleted secret group the reader isn't in can be
 * restored too (whoever deleted it may have lost their role since): it stays hidden from them.
 */
function RestoreGroup({group, onSettled}: {group: AdminGroup; onSettled: () => void}) {
  const name = group.isHidden ? 'The secret group' : groupLabel(group);
  const refresh = useRefresh(onSettled);
  const restore = useMutation({
    mutationFn: () => groupsAdminApi.restoreGroup(group.id),
    onSuccess: () =>
      toast('positive', group.isHidden ? `${name} was restored` : `${name} restored`),
    onError: error =>
      toast(
        'negative',
        `${name} wasn’t restored. ${refusal(error)}`,
        tryAgain(error, () => restore.mutate())
      ),
    onSettled: refresh
  });
  const archived = group.archivedAt ? ' It stays archived.' : '';
  return (
    <AlertDialog
      title={
        group.isHidden
          ? `Restore the secret group created ${hiddenCreated(group)}?`
          : `Restore ${name}?`
      }
      variant="confirmation"
      primaryActionLabel="Restore"
      cancelLabel="Cancel"
      onPrimaryAction={() => restore.mutate()}>
      {group.isHidden
        ? `It comes back as it was, for its members. You’re not in it, so you still ` +
          `won’t see its name or posts.${archived}`
        : `Its members, posts and settings come back as they were.${archived}`}
    </AlertDialog>
  );
}
