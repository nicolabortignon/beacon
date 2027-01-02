import type {
  CompletePasswordResetRequest,
  PasswordResetPreview,
  SessionResponse
} from '@beacon/core';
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
import {clearAccountData, sessionQuery, SIGNS_OUT} from '../lib/session';
import {toast} from '../lib/toast';
import {dropKeptUnsentPosts} from '../lib/unsent';
import {
  confirmPasswordError,
  newPasswordError,
  PASSWORD_RULES,
  weakPasswordMessage
} from '../lib/validation';
import {COOKIE_DROPPED_MESSAGE} from './sign-in';

const TITLE = 'Reset password';
const HEADING = 'Reset your password';

/** The one answer for every link that can't be used: unknown, expired, used or revoked. */
export const BAD_RESET_LINK_MESSAGE =
  'This link has expired or was already used. Ask an admin for a new one.';

/** Whether the server said the link can't be used. */
function isBadLink(error: unknown): boolean {
  const problem = problemOf(error);
  return problem?.code === 'reset_link_invalid' || problem?.status === 404;
}

/**
 * Using a password reset link (Hadar): shows whose account it's for, then sets the new password,
 * which signs them out everywhere else and signs them in here.
 */
export function ResetPasswordPage() {
  const {token} = useParams({from: '/reset/$token'});
  const preview = useQuery({
    queryKey: ['reset', token],
    queryFn: ({signal}) => accountsApi.passwordResetPreview(token, signal),
    staleTime: Infinity
  });
  // Set when the link stopped working between opening the page and using it.
  const [wasRefused, setWasRefused] = useState(false);
  // Who was signed in when the page opened. Resetting would silently switch accounts, so they
  // sign out first.
  const signedIn = useLoaderData({from: '/reset/$token'});
  const [hasSignedOut, setHasSignedOut] = useState(false);

  if (wasRefused || isBadLink(preview.error)) return <BadLink takesFocus={wasRefused} />;
  if (preview.isError) {
    return (
      <AuthLayout
        title={TITLE}
        heading="This link couldn’t be loaded"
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
      <AuthLayout title={TITLE} heading="Opening your link">
        <ProgressCircle
          isIndeterminate
          aria-label="Loading the link"
          styles={style({alignSelf: 'center'})}
        />
      </AuthLayout>
    );
  }
  if (signedIn && !hasSignedOut) {
    return (
      <SignOutFirst
        session={signedIn}
        reset={preview.data}
        onSignedOut={() => setHasSignedOut(true)}
      />
    );
  }
  return <ResetForm token={token} reset={preview.data} onRefused={() => setWasRefused(true)} />;
}

/** The link can't be used. After a refused reset, the message takes focus: the form is gone. */
function BadLink({takesFocus}: {takesFocus: boolean}) {
  return (
    <AuthLayout title={TITLE} heading={HEADING}>
      <InlineAlert variant="negative" autoFocus={takesFocus}>
        <Content>
          {BAD_RESET_LINK_MESSAGE} <Link href="/sign-in">Go to sign in</Link>
        </Content>
      </InlineAlert>
    </AuthLayout>
  );
}

function SignOutFirst({
  session: {user},
  reset,
  onSignedOut
}: {
  session: SessionResponse;
  reset: PasswordResetPreview;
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
      title={TITLE}
      heading={HEADING}
      intro={
        `You’re signed in as ${user.displayName} (${user.email}). To reset the password for ` +
        `${reset.email}, sign out first.`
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

function ResetForm({
  token,
  reset,
  onRefused
}: {
  token: string;
  reset: PasswordResetPreview;
  onRefused: () => void;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  // Each failure gets a new id, so a repeated error is announced and focused again.
  const [failure, setFailure] = useState<{id: number; message: string} | null>(null);

  // Server errors on fields: focus the first one, so its message is read out.
  const fields = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (Object.keys(fieldErrors).length > 0) focusFirstInvalid(fields.current);
  }, [fieldErrors]);

  const complete = useMutation({
    mutationFn: (request: CompletePasswordResetRequest) =>
      accountsApi.completePasswordReset(token, request),
    onSuccess: async () => {
      // As after signing in: nothing cached for anyone before may show, and the new session is
      // loaded before going on, since a dropped cookie would only bounce back to sign in.
      clearAccountData(queryClient);
      try {
        await queryClient.fetchQuery(sessionQuery);
      } catch (error) {
        const message = isUnauthorized(error) ? COOKIE_DROPPED_MESSAGE : errorMessage(error);
        setFailure(previous => ({id: (previous?.id ?? 0) + 1, message}));
        return;
      }
      await router.navigate({to: '/', replace: true});
      // The spent link's preview (whose account it was) goes too, once this page, which would
      // load it again, is gone.
      queryClient.removeQueries({queryKey: ['reset', token], exact: true});
      toast('positive', 'Your password was reset.');
    },
    onError: error => {
      if (isBadLink(error)) {
        onRefused();
        return;
      }
      const problem = problemOf(error);
      const errors =
        problem?.code === 'weak_password'
          ? {newPassword: weakPasswordMessage(problem)}
          : problem?.code === 'validation_failed'
            ? problem.fieldErrorsIn(['newPassword'])
            : {};
      if (Object.keys(errors).length > 0) {
        setFieldErrors(errors);
      } else {
        setFailure(previous => ({id: (previous?.id ?? 0) + 1, message: errorMessage(error)}));
      }
    }
  });

  // The form is always handled here: if the browser sent it, the password would end up in the URL.
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFailure(null);
    complete.mutate({newPassword, client: 'web'});
  }

  return (
    <AuthLayout
      title={TITLE}
      heading={HEADING}
      intro={`For ${reset.displayName} (${reset.email}) at ${reset.orgName}.`}>
      {failure && (
        <InlineAlert key={failure.id} variant="negative" autoFocus>
          <Content>{failure.message}</Content>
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
            value={reset.email}
          />
          <TextField
            label="New password"
            name="newPassword"
            type="password"
            autoComplete="new-password"
            isRequired
            description={PASSWORD_RULES}
            value={newPassword}
            onChange={value => {
              setNewPassword(value);
              setFieldErrors(({newPassword: _cleared, ...rest}) => rest);
            }}
            validate={value =>
              value === '' ? 'Enter a new password.' : newPasswordError(value, reset.email)
            }
          />
          <TextField
            label="Confirm new password"
            name="confirmPassword"
            type="password"
            autoComplete="new-password"
            isRequired
            value={confirmation}
            onChange={setConfirmation}
            validate={value => confirmPasswordError(value, newPassword)}
          />
          <Button type="submit" variant="accent" isPending={complete.isPending}>
            Reset password
          </Button>
        </Form>
      </div>
    </AuthLayout>
  );
}
