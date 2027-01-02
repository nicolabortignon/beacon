import type {AcceptInviteRequest, InvitePreview, SessionResponse} from '@beacon/core';
import {
  Button,
  ButtonGroup,
  Content,
  Form,
  InlineAlert,
  Link,
  LinkButton,
  ProgressCircle,
  TextField
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useLoaderData, useParams, useRouter} from '@tanstack/react-router';
import {type FormEvent, useEffect, useRef, useState} from 'react';
import {AuthLayout} from '../app/AuthLayout';
import {focusFirstInvalid} from '../app/focusFirstInvalid';
import {accountsApi} from '../lib/accounts';
import {errorMessage} from '../lib/errors';
import {isUnauthorized, problemOf} from '../lib/http';
import {clearAccountData, SIGNS_OUT} from '../lib/session';
import {toast} from '../lib/toast';
import {dropKeptUnsentPosts} from '../lib/unsent';
import {newPasswordError, PASSWORD_RULES, required, WEAK_PASSWORD_MESSAGE} from '../lib/validation';

type Unusable = 'invalid' | 'expired';

/** Why an invite can't be used, if the server said so. */
function unusableReason(error: unknown): Unusable | undefined {
  const problem = problemOf(error);
  if (problem?.code === 'invite_expired' || problem?.status === 410) return 'expired';
  if (problem?.code === 'invite_invalid' || problem?.status === 404) return 'invalid';
  return undefined;
}

/**
 * Accepting an invite link: shows which organisation and email address it's for, then creates
 * the person's account and signs them in.
 */
export function InvitePage() {
  const {token} = useParams({from: '/invite/$token'});
  const preview = useQuery({
    queryKey: ['invite', token],
    queryFn: ({signal}) => accountsApi.invitePreview(token, signal),
    staleTime: Infinity
  });
  const [unusable, setUnusable] = useState<Unusable | undefined>();
  // Who was signed in when the page opened. Accepting would silently switch accounts, so they
  // sign out first.
  const signedIn = useLoaderData({from: '/invite/$token'});
  const [hasSignedOut, setHasSignedOut] = useState(false);

  const reason = unusable ?? unusableReason(preview.error);
  if (reason === 'expired') {
    return (
      <UnusableInvite
        heading="This invite has expired"
        intro="Invites last 7 days. Ask the person who invited you to send a new link."
      />
    );
  }
  if (reason === 'invalid') {
    return (
      <UnusableInvite
        heading="This invite link doesn’t work"
        intro={
          'It may be mistyped, or it has been used or revoked. Ask the person who invited you ' +
          'for a new link.'
        }
      />
    );
  }
  if (preview.isError) {
    return (
      <AuthLayout
        title="Invite"
        heading="This invite couldn’t be loaded"
        intro={errorMessage(preview.error)}>
        <ButtonGroup>
          <Button variant="secondary" onPress={() => void preview.refetch()}>
            Try again
          </Button>
        </ButtonGroup>
      </AuthLayout>
    );
  }
  if (!preview.data) {
    return (
      <AuthLayout title="Invite" heading="Opening your invite">
        <ProgressCircle
          isIndeterminate
          aria-label="Loading the invite"
          styles={style({alignSelf: 'center'})}
        />
      </AuthLayout>
    );
  }
  if (signedIn && !hasSignedOut) {
    return (
      <SignOutFirst
        session={signedIn}
        invite={preview.data}
        onSignedOut={() => setHasSignedOut(true)}
      />
    );
  }
  return <AcceptInvite token={token} invite={preview.data} onUnusable={setUnusable} />;
}

function SignOutFirst({
  session: {user},
  invite,
  onSignedOut
}: {
  session: SessionResponse;
  invite: InvitePreview;
  onSignedOut: () => void;
}) {
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState<{id: number; message: string} | null>(null);
  const signOut = useMutation({
    mutationFn: accountsApi.logout,
    meta: SIGNS_OUT,
    onSuccess: () => {
      clearAccountData(queryClient);
      dropKeptUnsentPosts();
      onSignedOut();
    },
    onError: error => {
      if (isUnauthorized(error)) {
        // That session had already ended.
        clearAccountData(queryClient);
        dropKeptUnsentPosts();
        onSignedOut();
        return;
      }
      setFailure(previous => ({
        id: (previous?.id ?? 0) + 1,
        message: `You couldn’t be signed out. ${errorMessage(error)}`
      }));
    }
  });
  return (
    <AuthLayout
      title={`Join ${invite.orgName}`}
      heading={`Join ${invite.orgName}`}
      intro={
        `You’re signed in as ${user.displayName} (${user.email}). To accept this invite for ` +
        `${invite.email}, sign out first.`
      }>
      {failure && (
        <InlineAlert key={failure.id} variant="negative" autoFocus>
          <Content>{failure.message}</Content>
        </InlineAlert>
      )}
      <ButtonGroup>
        <Button variant="accent" onPress={() => signOut.mutate()} isPending={signOut.isPending}>
          Sign out and continue
        </Button>
        <LinkButton href="/" variant="secondary">
          Go to Beacon
        </LinkButton>
      </ButtonGroup>
    </AuthLayout>
  );
}

function UnusableInvite({heading, intro}: {heading: string; intro: string}) {
  return (
    <AuthLayout title="Invite" heading={heading} intro={intro}>
      <ButtonGroup>
        <LinkButton href="/sign-in" variant="secondary">
          Go to sign in
        </LinkButton>
      </ButtonGroup>
    </AuthLayout>
  );
}

function AcceptInvite({
  token,
  invite,
  onUnusable
}: {
  token: string;
  invite: InvitePreview;
  onUnusable: (reason: Unusable) => void;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  // The name they were invited with, if any, to keep or change.
  const [displayName, setDisplayName] = useState(invite.displayName ?? '');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<{
    id: number;
    message: string;
    offerSignIn?: boolean;
  } | null>(null);

  // Server errors on fields: focus the first one, so its message is read out.
  const fields = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (Object.keys(fieldErrors).length > 0) focusFirstInvalid(fields.current);
  }, [fieldErrors]);

  const accept = useMutation({
    mutationFn: (request: AcceptInviteRequest) => accountsApi.acceptInvite(token, request),
    onSuccess: async () => {
      clearAccountData(queryClient);
      await router.navigate({to: '/', replace: true});
      toast('positive', `Welcome to ${invite.orgName}.`);
    },
    onError: error => {
      const reason = unusableReason(error);
      if (reason) {
        onUnusable(reason);
        return;
      }
      const problem = problemOf(error);
      const errors =
        problem?.code === 'weak_password'
          ? {password: WEAK_PASSWORD_MESSAGE}
          : problem?.code === 'validation_failed'
            ? problem.fieldErrorsIn(['displayName', 'password'])
            : {};
      if (Object.keys(errors).length > 0) {
        setFieldErrors(errors);
      } else if (problem?.code === 'email_taken') {
        setFailure(previous => ({
          id: (previous?.id ?? 0) + 1,
          message: `There’s already an account for ${invite.email}. Sign in with it instead.`,
          offerSignIn: true
        }));
      } else {
        setFailure(previous => ({id: (previous?.id ?? 0) + 1, message: errorMessage(error)}));
      }
    }
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFailure(null);
    accept.mutate({displayName: displayName.trim(), password, client: 'web'});
  }

  return (
    <AuthLayout
      title={`Join ${invite.orgName}`}
      heading={`Join ${invite.orgName}`}
      intro={
        `You’ve been invited to ${invite.orgName} on Beacon. Choose the name colleagues will ` +
        'see and a password to finish.'
      }>
      {failure && (
        <InlineAlert key={failure.id} variant="negative" autoFocus>
          <Content>
            {failure.message}
            {failure.offerSignIn && (
              <>
                {' '}
                <Link href="/sign-in">Go to sign in</Link>
              </>
            )}
          </Content>
        </InlineAlert>
      )}
      <div ref={fields}>
        <Form onSubmit={submit} validationErrors={fieldErrors}>
          {/* Read-only, and marked as the username so password managers file the password
              under it. */}
          <TextField
            label="Email"
            name="email"
            type="email"
            autoComplete="username"
            isReadOnly
            value={invite.email}
          />
          <TextField
            label="Full name"
            name="displayName"
            autoComplete="name"
            isRequired
            value={displayName}
            onChange={value => {
              setDisplayName(value);
              setFieldErrors(({displayName: _cleared, ...rest}) => rest);
            }}
            validate={required('Enter your name.')}
          />
          <TextField
            label="Password"
            name="password"
            type="password"
            autoComplete="new-password"
            isRequired
            description={PASSWORD_RULES}
            value={password}
            onChange={value => {
              setPassword(value);
              setFieldErrors(({password: _cleared, ...rest}) => rest);
            }}
            validate={value => newPasswordError(value, invite.email)}
          />
          <Button type="submit" variant="accent" isPending={accept.isPending}>
            {`Join ${invite.orgName}`}
          </Button>
        </Form>
      </div>
    </AuthLayout>
  );
}
