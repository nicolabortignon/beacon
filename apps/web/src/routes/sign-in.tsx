import type {LoginRequest} from '@beacon/core';
import {
  Button,
  Content,
  Disclosure,
  DisclosurePanel,
  DisclosureTitle,
  Form,
  InlineAlert,
  TextField
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useRouter, useSearch} from '@tanstack/react-router';
import {type FormEvent, useState} from 'react';
import {AuthLayout} from '../app/AuthLayout';
import {accountsApi} from '../lib/accounts';
import {errorMessage} from '../lib/errors';
import {formatWait} from '../lib/format';
import {isUnauthorized, problemOf} from '../lib/http';
import {clearAccountData, sessionQuery, setupStatusQuery} from '../lib/session';
import {emailError, required} from '../lib/validation';

/** One message for every wrong email or password, so it never reveals who has an account. */
export const INVALID_CREDENTIALS_MESSAGE = 'Your email address or password is incorrect.';

/**
 * The sign-in worked but the browser didn't send the session cookie back. The server marks it
 * Secure when BEACON_PUBLIC_URL is https, and browsers drop Secure cookies over plain HTTP.
 */
export const COOKIE_DROPPED_MESSAGE =
  'Your browser didn’t keep the sign-in. If this address starts with http: rather than https:, ' +
  'ask your admin to check BEACON_PUBLIC_URL.';

function signInErrorMessage(error: unknown): string {
  const problem = problemOf(error);
  if (problem?.status === 401) return INVALID_CREDENTIALS_MESSAGE;
  if (problem?.code === 'rate_limited') {
    return `Too many sign-in attempts. Try again ${formatWait(problem.retryAfterSeconds)}.`;
  }
  return errorMessage(error);
}

export function SignInPage() {
  const {redirect: returnPath, reason} = useSearch({from: '/sign-in'});
  const router = useRouter();
  const queryClient = useQueryClient();
  const orgName = useQuery(setupStatusQuery).data?.orgName;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  // Each failure gets a new id, so a repeated error is announced and focused again.
  const [failure, setFailure] = useState<{id: number; message: string} | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const signIn = useMutation({
    mutationFn: (request: LoginRequest) => accountsApi.login(request),
    onSuccess: async () => {
      // Nothing cached for anyone before may show. Then the new session is loaded before going
      // on: if the browser dropped the cookie the server set, it would only bounce back here.
      clearAccountData(queryClient);
      try {
        await queryClient.fetchQuery(sessionQuery);
      } catch (error) {
        const message = isUnauthorized(error) ? COOKIE_DROPPED_MESSAGE : errorMessage(error);
        setFailure(previous => ({id: (previous?.id ?? 0) + 1, message}));
        return;
      }
      await router.navigate({href: returnPath ?? '/', replace: true});
    },
    onError: error => {
      const problem = problemOf(error);
      setFieldErrors(problem?.code === 'validation_failed' ? problem.fieldErrors : {});
      setFailure(previous => ({id: (previous?.id ?? 0) + 1, message: signInErrorMessage(error)}));
    }
  });

  // The form is always handled here: if the browser sent it, the password would end up in the URL.
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFailure(null);
    signIn.mutate({email: email.trim(), password, client: 'web'});
  }

  return (
    <AuthLayout
      title="Sign in"
      heading="Sign in"
      intro={orgName ? `Welcome back to ${orgName}.` : undefined}>
      {reason === 'password_changed' && (
        <InlineAlert variant="neutral">
          <Content>Your password was changed. Sign in again.</Content>
        </InlineAlert>
      )}
      {failure && (
        <InlineAlert key={failure.id} variant="negative" autoFocus>
          <Content>{failure.message}</Content>
        </InlineAlert>
      )}
      <Form onSubmit={submit} validationErrors={fieldErrors}>
        <TextField
          label="Email"
          name="email"
          type="email"
          autoComplete="username"
          isRequired
          value={email}
          onChange={setEmail}
          validate={emailError}
        />
        <TextField
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          isRequired
          value={password}
          onChange={setPassword}
          validate={required('Enter your password.')}
        />
        <Button type="submit" variant="accent" isPending={signIn.isPending}>
          Sign in
        </Button>
      </Form>
      {/* Reveals a sentence and asks the server nothing, so it gives nothing away about who has
          an account. */}
      <Disclosure isQuiet>
        <DisclosureTitle level={2}>Forgot your password?</DisclosureTitle>
        <DisclosurePanel>
          <p className={style({font: 'body', color: 'body', margin: 0})}>
            Ask an admin in your organisation for a password reset link.
          </p>
        </DisclosurePanel>
      </Disclosure>
    </AuthLayout>
  );
}
