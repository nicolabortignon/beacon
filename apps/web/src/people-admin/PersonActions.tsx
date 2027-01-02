import type {AdminPerson, CreateInviteResponse, OrgRole, User} from '@beacon/core';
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
  MenuItem,
  Radio,
  RadioGroup,
  Text
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {type Key, useState} from 'react';
import {errorMessage} from '../lib/errors';
import {
  ADMIN_PEOPLE_KEY,
  isOnlyOwner,
  type PersonAction,
  peopleAdminApi,
  personActions,
  personName,
  ROLE_DESCRIPTIONS,
  ROLE_LABELS,
  rolesOffered
} from '../lib/peopleAdmin';
import {sessionQuery} from '../lib/session';
import {toast, tryAgain} from '../lib/toast';
import {InviteLink} from './InviteDialog';
import {CreateResetLink} from './ResetPasswordDialog';

const MENU_LABELS: Record<PersonAction, string> = {
  'change-role': 'Change role…',
  'reset-password': 'Create password reset link…',
  deactivate: 'Deactivate…',
  reactivate: 'Reactivate…',
  'renew-invite': 'Get a new link…',
  'revoke-invite': 'Revoke invite…'
};

const LAST_OWNER = 'The organisation needs at least one owner. Make someone else an owner first.';

const body = style({font: 'body', color: 'body', margin: 0});
const stack = style({display: 'flex', flexDirection: 'column', gap: 16});

function article(role: OrgRole): string {
  return role === 'member' ? 'a' : 'an';
}

/**
 * A person's actions in the console: a menu of what the reader may do to them (`personActions`),
 * each opening its dialog. `onSettled` runs once a change is done or has failed and the list has
 * been asked to refresh, so the page can move focus if the row went away.
 */
export function PersonActions({
  reader,
  person,
  activeOwners,
  onSettled
}: {
  reader: User;
  person: AdminPerson;
  activeOwners: number;
  onSettled: () => void;
}) {
  const [open, setOpen] = useState<PersonAction | null>(null);
  // Counts openings: S2's DialogContainer keeps its last dialog mounted while it closes, so one
  // opened again at once would otherwise keep its state (a link shown once, shown again).
  const [openings, setOpenings] = useState(0);
  const actions = personActions(reader, person);
  if (actions.length === 0) return null;
  const name = personName(person);
  const close = () => setOpen(null);
  return (
    <>
      <ActionMenu
        isQuiet
        aria-label={`Actions for ${name}`}
        onAction={(key: Key) => {
          setOpenings(count => count + 1);
          setOpen(key as PersonAction);
        }}>
        {actions.map(action => (
          <MenuItem key={action} id={action} textValue={MENU_LABELS[action].replace('…', '')}>
            <Text slot="label">{MENU_LABELS[action]}</Text>
          </MenuItem>
        ))}
      </ActionMenu>
      <DialogContainer onDismiss={close}>
        {open === 'change-role' && (
          <ChangeRoleDialog
            reader={reader}
            person={person}
            activeOwners={activeOwners}
            onDone={close}
            onSettled={onSettled}
          />
        )}
        {open === 'reset-password' && (
          <CreateResetLink key={openings} person={person} onDone={close} />
        )}
        {open === 'deactivate' && <Deactivate person={person} onSettled={onSettled} />}
        {open === 'reactivate' && <Reactivate person={person} onSettled={onSettled} />}
        {open === 'renew-invite' && (
          <RenewInvite key={openings} person={person} onDone={close} onSettled={onSettled} />
        )}
        {open === 'revoke-invite' && <RevokeInvite person={person} onSettled={onSettled} />}
      </DialogContainer>
    </>
  );
}

/**
 * Refreshes the console's list, and the directory and profiles, which a change can move someone
 * in or out of, then runs `onSettled`.
 */
function useRefresh(onSettled: () => void) {
  const queryClient = useQueryClient();
  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({queryKey: ADMIN_PEOPLE_KEY}),
      queryClient.invalidateQueries({queryKey: ['users']})
    ]);
    onSettled();
  };
}

/**
 * Choosing someone's role. The only owner's dialog explains how to hand on ownership instead of
 * offering roles, and changing your own role says what you'd lose.
 */
function ChangeRoleDialog({
  reader,
  person,
  activeOwners,
  onDone,
  onSettled
}: {
  reader: User;
  person: AdminPerson;
  activeOwners: number;
  onDone: () => void;
  onSettled: () => void;
}) {
  const name = personName(person);
  const isSelf = person.id === reader.id;
  const [role, setRole] = useState<OrgRole>(person.orgRole);
  const [failure, setFailure] = useState<{
    id: number;
    message: string;
  } | null>(null);
  const refresh = useRefresh(onSettled);
  const queryClient = useQueryClient();
  const change = useMutation({
    mutationFn: (to: OrgRole) => peopleAdminApi.changeRole(person.id, to),
    onSuccess: changed => {
      toast(
        'positive',
        isSelf
          ? `You’re now ${article(changed.orgRole)} ${ROLE_LABELS[changed.orgRole].toLowerCase()}`
          : `${name} is now ${article(changed.orgRole)} ${ROLE_LABELS[changed.orgRole].toLowerCase()}`
      );
      onDone();
      // Your own role decides what you may do here: the session learns it at once.
      if (isSelf) void queryClient.invalidateQueries({queryKey: sessionQuery.queryKey});
    },
    onError: error =>
      setFailure(previous => ({
        id: (previous?.id ?? 0) + 1,
        message: errorMessage(error, {
          last_owner: LAST_OWNER,
          forbidden: 'You can’t give this role. Only owners make or change owners.'
        })
      })),
    onSettled: refresh
  });

  if (isOnlyOwner(person, activeOwners)) {
    return (
      <Dialog>
        <Heading slot="title">
          {isSelf ? 'You’re the only owner' : `${name} is the only owner`}
        </Heading>
        <Content>
          <p className={body}>
            {isSelf
              ? 'The organisation needs at least one owner, so you can’t change your role yet. To hand on ownership, first make someone else an owner: choose Change role in their actions. Then you can change your own role.'
              : `The organisation needs at least one owner, so ${name}’s role can’t change yet. Make someone else an owner first.`}
          </p>
        </Content>
        <ButtonGroup>
          <Button variant="secondary" onPress={onDone}>
            Close
          </Button>
        </ButtonGroup>
      </Dialog>
    );
  }

  const losesAdmin = isSelf && role === 'member' && person.orgRole !== 'member';
  const losesOwner = isSelf && person.orgRole === 'owner' && role !== 'owner';
  return (
    <Dialog>
      <Heading slot="title">{isSelf ? 'Change your role' : `Change ${name}’s role`}</Heading>
      <Content>
        <div className={stack}>
          {failure && (
            <InlineAlert key={failure.id} variant="negative" autoFocus>
              <Content>{failure.message}</Content>
            </InlineAlert>
          )}
          <RadioGroup label="Role" value={role} onChange={value => setRole(value as OrgRole)}>
            {rolesOffered(reader).map(option => (
              <Radio key={option} value={option}>
                {`${ROLE_LABELS[option]}: ${ROLE_DESCRIPTIONS[option]}`}
              </Radio>
            ))}
          </RadioGroup>
          {(losesAdmin || losesOwner) && (
            <InlineAlert variant="notice">
              <Heading>You’re changing your own role</Heading>
              <Content>
                {losesAdmin
                  ? 'You’ll lose access to Admin. Another owner or admin can change it back.'
                  : 'You’ll no longer be an owner. Another owner can change it back.'}
              </Content>
            </InlineAlert>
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
          onPress={() => (role === person.orgRole ? onDone() : change.mutate(role))}>
          Change role
        </Button>
      </ButtonGroup>
    </Dialog>
  );
}

function Deactivate({person, onSettled}: {person: AdminPerson; onSettled: () => void}) {
  const name = personName(person);
  const refresh = useRefresh(onSettled);
  const deactivate = useMutation({
    mutationFn: () => peopleAdminApi.deactivate(person.id),
    onSuccess: () => toast('positive', `${name} deactivated`),
    onError: error =>
      toast(
        'negative',
        `${name} wasn’t deactivated. ${errorMessage(error, {last_owner: LAST_OWNER})}`,
        tryAgain(error, () => deactivate.mutate())
      ),
    onSettled: refresh
  });
  return (
    <AlertDialog
      title={`Deactivate ${name}?`}
      variant="destructive"
      primaryActionLabel="Deactivate"
      cancelLabel="Cancel"
      onPrimaryAction={() => deactivate.mutate()}>
      {`They’ll be signed out on every device and can’t sign in. Their posts, comments and ` +
        `messages stay, under their name. They leave the directory, search and the org chart; ` +
        `people who report to them keep them as manager. You can reactivate them at any time.`}
    </AlertDialog>
  );
}

function Reactivate({person, onSettled}: {person: AdminPerson; onSettled: () => void}) {
  const name = personName(person);
  const refresh = useRefresh(onSettled);
  const reactivate = useMutation({
    mutationFn: () => peopleAdminApi.reactivate(person.id),
    onSuccess: () => toast('positive', `${name} reactivated`),
    onError: error =>
      toast(
        'negative',
        `${name} wasn’t reactivated. ${errorMessage(error)}`,
        tryAgain(error, () => reactivate.mutate())
      ),
    onSettled: refresh
  });
  return (
    <AlertDialog
      title={`Reactivate ${name}?`}
      variant="confirmation"
      primaryActionLabel="Reactivate"
      cancelLabel="Cancel"
      onPrimaryAction={() => reactivate.mutate()}>
      {`They can sign in again with their existing password, and they’ll be back in the ` +
        `directory, search and the org chart. Devices signed in before stay signed out.`}
    </AlertDialog>
  );
}

/** A new link for an invited person: confirm, since the old one stops working, then copy it. */
function RenewInvite({
  person,
  onDone,
  onSettled
}: {
  person: AdminPerson;
  onDone: () => void;
  onSettled: () => void;
}) {
  const [created, setCreated] = useState<CreateInviteResponse | null>(null);
  const [failure, setFailure] = useState<{
    id: number;
    message: string;
  } | null>(null);
  const refresh = useRefresh(onSettled);
  const renew = useMutation({
    mutationFn: () => peopleAdminApi.renewInvite(person.id),
    onSuccess: setCreated,
    onError: error =>
      setFailure(previous => ({
        id: (previous?.id ?? 0) + 1,
        message: errorMessage(error)
      })),
    onSettled: refresh
  });
  if (created) {
    return (
      <Dialog>
        <Heading slot="title">New invite link ready</Heading>
        <Content>
          <InviteLink {...created} />
        </Content>
        <ButtonGroup>
          <Button variant="accent" onPress={onDone}>
            Done
          </Button>
        </ButtonGroup>
      </Dialog>
    );
  }
  return (
    <Dialog>
      <Heading slot="title">{`Get a new invite link for ${person.email}?`}</Heading>
      <Content>
        <div className={stack}>
          {failure && (
            <InlineAlert key={failure.id} variant="negative" autoFocus>
              <Content>{failure.message}</Content>
            </InlineAlert>
          )}
          <p className={body}>
            Their current link stops working. The new one works once and expires in 7 days.
          </p>
        </div>
      </Content>
      <ButtonGroup>
        <Button variant="secondary" onPress={onDone}>
          Cancel
        </Button>
        <Button variant="accent" isPending={renew.isPending} onPress={() => renew.mutate()}>
          Get new link
        </Button>
      </ButtonGroup>
    </Dialog>
  );
}

function RevokeInvite({person, onSettled}: {person: AdminPerson; onSettled: () => void}) {
  const name = personName(person);
  const refresh = useRefresh(onSettled);
  const revoke = useMutation({
    mutationFn: () => peopleAdminApi.revokeInvite(person.id),
    onSuccess: () => toast('positive', `Invite for ${person.email} revoked`),
    onError: error =>
      toast(
        'negative',
        `The invite wasn’t revoked. ${errorMessage(error)}`,
        tryAgain(error, () => revoke.mutate())
      ),
    onSettled: refresh
  });
  return (
    <AlertDialog
      title={`Revoke ${name}’s invite?`}
      variant="destructive"
      primaryActionLabel="Revoke"
      cancelLabel="Cancel"
      onPrimaryAction={() => revoke.mutate()}>
      {`Their link stops working and they’re removed from People. You can invite them again at ` +
        `any time.`}
    </AlertDialog>
  );
}
