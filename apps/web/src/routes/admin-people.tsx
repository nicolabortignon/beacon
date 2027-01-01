import type {CreateInviteRequest, CreateInviteResponse, Invite, InviteRole} from '@beacon/core';
import {
  ActionButton,
  AlertDialog,
  Button,
  ButtonGroup,
  Cell,
  Column,
  Content,
  DialogTrigger,
  Form,
  Heading,
  IllustratedMessage,
  InlineAlert,
  LinkButton,
  Picker,
  PickerItem,
  ProgressCircle,
  Row,
  TableBody,
  TableHeader,
  TableView,
  Text,
  TextField,
  type TextFieldRef
} from '@react-spectrum/s2';
import CopyIcon from '@react-spectrum/s2/icons/Copy';
import {focusRing, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {queryOptions, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Outlet, useLocation} from '@tanstack/react-router';
import {type FormEvent, useEffect, useRef, useState} from 'react';
import {Link, type LinkRenderProps} from 'react-aria-components';
import {focusFirstInvalid} from '../app/focusFirstInvalid';
import {PageHeading} from '../app/PageHeading';
import {PageLayout, PageSection} from '../app/PageLayout';
import {accountsApi} from '../lib/accounts';
import {errorMessage} from '../lib/errors';
import {formatDate, formatDateTime} from '../lib/format';
import {problemOf} from '../lib/http';
import {isAdminRole, setupStatusQuery, useCurrentUser} from '../lib/session';
import {toast, tryAgain} from '../lib/toast';
import {emailError} from '../lib/validation';

export const invitesQuery = queryOptions({
  queryKey: ['invites'],
  queryFn: ({signal}) => accountsApi.invites(signal)
});

const ROLE_LABELS: Record<InviteRole, string> = {member: 'Member', admin: 'Admin'};

// Metadata: Geist Mono at a fixed 12px.
const mono = style({
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]'
});

/** The Admin pages: owners have them all; admins all but those for owners only. */
const ADMIN_PAGES = [
  {href: '/admin/people', label: 'People', isOwnerOnly: false},
  {href: '/admin/announcements', label: 'Announcements', isOwnerOnly: false},
  {href: '/admin/audit', label: 'Audit log', isOwnerOnly: false},
  {href: '/admin/sample-data', label: 'Sample data', isOwnerOnly: true}
] as const;

// Lined up with the page below it (see PageLayout).
const adminNav = style({
  display: 'flex',
  gap: 24,
  width: 'full',
  maxWidth: 960,
  boxSizing: 'border-box',
  paddingX: {default: 16, md: 32},
  paddingTop: 16
});

// Like S2's tabs: quieter until hovered, and the current page bold and underlined.
const adminNavLink = style<LinkRenderProps>({
  ...focusRing(),
  font: 'ui',
  fontWeight: {default: 'medium', isCurrent: 'bold'},
  color: {
    default: 'neutral-subdued',
    isHovered: 'neutral',
    isCurrent: 'neutral',
    forcedColors: 'LinkText'
  },
  textDecoration: 'none',
  paddingY: 4,
  borderStyle: 'solid',
  borderTopWidth: 0,
  borderStartWidth: 0,
  borderEndWidth: 0,
  borderBottomWidth: 2,
  borderColor: {
    default: 'transparent',
    isCurrent: 'gray-800',
    forcedColors: {default: 'transparent', isCurrent: 'LinkText'}
  },
  disableTapHighlight: true
});

/** The way between the Admin pages someone may use; the current one is marked for screen readers. */
function AdminNav({isOwner}: {isOwner: boolean}) {
  const pathname = useLocation({select: location => location.pathname});
  return (
    <nav aria-label="Admin" className={adminNav}>
      {ADMIN_PAGES.filter(page => isOwner || !page.isOwnerOnly).map(({href, label}) => (
        <Link
          key={href}
          href={href}
          aria-current={pathname === href ? 'page' : undefined}
          className={adminNavLink}>
          {label}
        </Link>
      ))}
    </nav>
  );
}

/**
 * Admin is for owners and admins; anyone else is told so, rather than shown a broken page. Both
 * get the navigation between the Admin pages they may use.
 */
export function AdminLayout() {
  const user = useCurrentUser();
  if (!user) return null;
  if (!isAdminRole(user.orgRole)) {
    return (
      <div className={style({display: 'flex', flexGrow: 1, justifyContent: 'center', padding: 32})}>
        <title>Admin · Beacon</title>
        <IllustratedMessage>
          <PageHeading>You don’t have access to Admin</PageHeading>
          <Content>
            Admin is for your organisation’s owners and admins. Ask one of them if something needs
            changing.
          </Content>
          <ButtonGroup>
            <LinkButton href="/" variant="secondary">
              Go to Home
            </LinkButton>
          </ButtonGroup>
        </IllustratedMessage>
      </div>
    );
  }
  return (
    <>
      <AdminNav isOwner={user.orgRole === 'owner'} />
      <Outlet />
    </>
  );
}

/** Inviting people by link, and the invites still waiting to be used. */
export function AdminPeoplePage() {
  const user = useCurrentUser();
  const pendingHeading = useRef<HTMLHeadingElement>(null);
  const orgName = useQuery(setupStatusQuery).data?.orgName ?? 'your organisation';
  return (
    <PageLayout
      title="Manage people"
      description={
        `Invite colleagues to ${orgName}. Beacon doesn’t send emails yet, so you share each ` +
        'invite link yourself.'
      }>
      <PageSection heading="Invite someone">
        <InviteForm canInviteAdmins={user?.orgRole === 'owner'} />
      </PageSection>
      <PageSection
        heading="Pending invites"
        description="Each link works once and expires after 7 days."
        headingRef={pendingHeading}>
        <PendingInvites
          canRevokeAdminInvites={user?.orgRole === 'owner'}
          onRevoked={() => pendingHeading.current?.focus()}
        />
      </PageSection>
    </PageLayout>
  );
}

function InviteForm({canInviteAdmins}: {canInviteAdmins: boolean}) {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<InviteRole>('member');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<{id: number; message: string} | null>(null);
  const [created, setCreated] = useState<CreateInviteResponse | null>(null);

  // Server errors on fields: focus the first one, so its message is read out.
  const fields = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (Object.keys(fieldErrors).length > 0) focusFirstInvalid(fields.current);
  }, [fieldErrors]);

  const create = useMutation({
    mutationFn: (request: CreateInviteRequest) => accountsApi.createInvite(request),
    onSuccess: response => {
      setCreated(response);
      setEmail('');
      setRole('member');
      void queryClient.invalidateQueries({queryKey: invitesQuery.queryKey});
    },
    onError: error => {
      const problem = problemOf(error);
      const errors =
        problem?.code === 'email_taken'
          ? {email: 'This person already has an account or a pending invite.'}
          : problem?.code === 'validation_failed'
            ? problem.fieldErrorsIn(canInviteAdmins ? ['email', 'orgRole'] : ['email'])
            : {};
      if (Object.keys(errors).length > 0) {
        setFieldErrors(errors);
      } else {
        const message = errorMessage(error, {
          forbidden:
            'You don’t have permission to send this invite. Only owners can invite admins.'
        });
        setFailure(previous => ({id: (previous?.id ?? 0) + 1, message}));
      }
    }
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFailure(null);
    setCreated(null);
    create.mutate({email: email.trim(), ...(canInviteAdmins ? {orgRole: role} : {})});
  }

  return (
    <div
      ref={fields}
      className={style({display: 'flex', flexDirection: 'column', gap: 24, maxWidth: 560})}>
      {failure && (
        <InlineAlert key={failure.id} variant="negative" autoFocus>
          <Content>{failure.message}</Content>
        </InlineAlert>
      )}
      <Form onSubmit={submit} validationErrors={fieldErrors}>
        <TextField
          label="Email address"
          name="email"
          type="email"
          isRequired
          value={email}
          onChange={value => {
            setEmail(value);
            setFieldErrors({});
          }}
          validate={emailError}
        />
        {canInviteAdmins ? (
          <Picker
            label="Role"
            name="orgRole"
            description="Admins can invite people and manage the organisation."
            selectedKey={role}
            onSelectionChange={key => setRole(key === 'admin' ? 'admin' : 'member')}>
            <PickerItem id="member">Member</PickerItem>
            <PickerItem id="admin">Admin</PickerItem>
          </Picker>
        ) : (
          <p className={style({font: 'body', color: 'body', margin: 0})}>
            They’ll join as a member. Only owners can invite admins.
          </p>
        )}
        <Button type="submit" variant="accent" isPending={create.isPending}>
          Create invite link
        </Button>
      </Form>
      {created && <CreatedInvite key={created.invite.id} {...created} />}
    </div>
  );
}

function CreatedInvite({invite, inviteUrl}: CreateInviteResponse) {
  const field = useRef<TextFieldRef>(null);

  async function copy() {
    try {
      // Missing outside secure contexts, such as a server reached over plain HTTP.
      if (!navigator.clipboard) throw new Error('No clipboard access');
      await navigator.clipboard.writeText(inviteUrl);
      toast('positive', 'Invite link copied.');
    } catch {
      field.current?.select();
      toast('neutral', 'The link is selected: press Ctrl+C, or ⌘C on a Mac, to copy it.');
    }
  }

  return (
    <div className={style({display: 'flex', flexDirection: 'column', gap: 16})}>
      <InlineAlert variant="positive" autoFocus>
        <Heading>Invite link ready</Heading>
        <Content>
          {`Send this link to ${invite.email} as ${ROLE_LABELS[invite.orgRole].toLowerCase()}. ` +
            `It works once and expires on ${formatDateTime(invite.expiresAt)}.`}
        </Content>
      </InlineAlert>
      <div className={style({display: 'flex', alignItems: 'end', gap: 8})}>
        <TextField
          ref={field}
          label="Invite link"
          value={inviteUrl}
          isReadOnly
          styles={style({flexGrow: 1})}
        />
        <Button variant="secondary" onPress={() => void copy()}>
          <CopyIcon />
          <Text>Copy link</Text>
        </Button>
      </div>
    </div>
  );
}

/**
 * `onRevoked` runs once an invite is revoked, when its row (and focused button) goes away. Only
 * owners may revoke an admin's invite (the server refuses admins), so only they get its button.
 */
function PendingInvites({
  canRevokeAdminInvites,
  onRevoked
}: {
  canRevokeAdminInvites: boolean;
  onRevoked: () => void;
}) {
  const invites = useQuery(invitesQuery);
  if (invites.isPending) return <ProgressCircle isIndeterminate aria-label="Loading invites" />;
  if (invites.isError) {
    return (
      <IllustratedMessage>
        <Heading>Pending invites couldn’t be loaded</Heading>
        <Content>{errorMessage(invites.error)}</Content>
        <ButtonGroup>
          <Button variant="secondary" onPress={() => void invites.refetch()}>
            Try again
          </Button>
        </ButtonGroup>
      </IllustratedMessage>
    );
  }
  return (
    <TableView aria-label="Pending invites" styles={style({width: 'full', maxHeight: 480})}>
      <TableHeader>
        <Column isRowHeader>Email</Column>
        <Column>Role</Column>
        <Column>Invited by</Column>
        <Column>Expires</Column>
        <Column align="end">Actions</Column>
      </TableHeader>
      <TableBody
        items={invites.data.items}
        renderEmptyState={() => (
          <IllustratedMessage>
            <Heading>No pending invites</Heading>
            <Content>Invites appear here until they’re accepted, revoked or expire.</Content>
          </IllustratedMessage>
        )}>
        {invite => (
          <Row id={invite.id}>
            <Cell>{invite.email}</Cell>
            <Cell>{ROLE_LABELS[invite.orgRole]}</Cell>
            <Cell>{invite.invitedBy.displayName}</Cell>
            <Cell>
              <span className={mono}>{formatDate(invite.expiresAt)}</span>
            </Cell>
            <Cell>
              {(invite.orgRole !== 'admin' || canRevokeAdminInvites) && (
                <RevokeInvite invite={invite} onRevoked={onRevoked} />
              )}
            </Cell>
          </Row>
        )}
      </TableBody>
    </TableView>
  );
}

function RevokeInvite({invite, onRevoked}: {invite: Invite; onRevoked: () => void}) {
  const queryClient = useQueryClient();
  const revoke = useMutation({
    mutationFn: () => accountsApi.revokeInvite(invite.id),
    onSuccess: () => {
      onRevoked();
      toast('positive', `Invite for ${invite.email} revoked.`);
    },
    onError: error =>
      toast(
        'negative',
        `The invite wasn’t revoked. ${errorMessage(error)}`,
        tryAgain(error, () => revoke.mutate())
      ),
    onSettled: () => queryClient.invalidateQueries({queryKey: invitesQuery.queryKey})
  });
  return (
    <DialogTrigger>
      <ActionButton
        isPending={revoke.isPending}
        aria-label={`Revoke invite for ${invite.email}`}>
        Revoke
      </ActionButton>
      <AlertDialog
        title="Revoke this invite?"
        variant="destructive"
        primaryActionLabel="Revoke"
        cancelLabel="Cancel"
        onPrimaryAction={() => revoke.mutate()}>
        {`The link for ${invite.email} will stop working. You can invite them again at any time.`}
      </AlertDialog>
    </DialogTrigger>
  );
}
