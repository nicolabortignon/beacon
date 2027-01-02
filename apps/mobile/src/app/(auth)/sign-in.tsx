import { checkServer } from '@beacon/core';
import { Button, InlineAlert, Text, TextField, useTheme } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { View, type TextInput } from 'react-native';
import { BrandTile } from '@/components/BrandTile';
import { FormScreen } from '@/components/Screen';
import { signInNotice, submitSignIn } from '@/lib/forms';
import type { ErrorMessage } from '@/lib/messages';
import { displayHost } from '@/lib/serverAddress';
import { useSession } from '@/lib/session';
import type { FieldErrors, SignInField } from '@/lib/validation';

/** Shows the server's version: known right after connecting, otherwise checked in the background. */
function useServerLabel(url: string, knownVersion: string | undefined): string {
  const [version, setVersion] = useState(knownVersion);
  const [unreachable, setUnreachable] = useState(false);

  useEffect(() => {
    setVersion(knownVersion);
    setUnreachable(false);
    if (url === '' || knownVersion !== undefined) return;
    let active = true;
    checkServer(url).then((result) => {
      if (!active) return;
      if (result.ok) setVersion(result.health.version);
      else setUnreachable(true);
    });
    return () => {
      active = false;
    };
  }, [url, knownVersion]);

  const host = displayHost(url);
  if (version !== undefined) return `Beacon ${version} · ${host}`;
  return unreachable ? `${host} · not reachable right now` : host;
}

export default function SignInScreen() {
  const { spacing } = useTheme();
  const router = useRouter();
  const { server, signIn, signedOutReason } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<SignInField>>({});
  const [alert, setAlert] = useState<ErrorMessage | null>(null);
  const [attempts, setAttempts] = useState(0);
  const [pending, setPending] = useState(false);
  const [forgotOpen, setForgotOpen] = useState(false);
  const passwordInput = useRef<ComponentRef<typeof TextInput>>(null);
  const serverLabel = useServerLabel(server?.url ?? '', server?.version);

  if (server === null) return null;

  const submit = async () => {
    if (pending) return;
    setPending(true);
    // The previous alert stays until this attempt's outcome replaces it.
    const outcome = await submitSignIn({ email, password }, signIn);
    // Signed in: the navigator replaces this screen with the app.
    if (outcome.kind === 'signed-in') return;
    setPending(false);
    if (outcome.kind === 'cancelled') return;
    setAttempts((count) => count + 1);
    setFieldErrors(outcome.fieldErrors);
    setAlert(outcome.alert);
  };

  const notice = signInNotice(alert, signedOutReason, attempts);

  return (
    <FormScreen
      footer={
        // Not while signing in: the answer would belong to the server being left.
        <Button variant="secondary" fillStyle="outline" disabled={pending} onPress={() => router.push('/connect')}>
          Change server
        </Button>
      }
    >
      <BrandTile />
      <View style={{ gap: spacing[100] }}>
        <Text variant="headingLg">Sign in</Text>
        <Text variant="meta">{serverLabel}</Text>
      </View>
      {notice !== null ? (
        // Neutral for the notice, so the Sign in button stays the only accent on the screen. Each
        // attempt reads its outcome out, even when it's the same error as last time.
        <InlineAlert variant={notice.tone === 'error' ? 'negative' : 'neutral'} title={notice.message.title} announceKey={attempts}>
          {notice.message.detail}
        </InlineAlert>
      ) : null}
      <TextField
        label="Email"
        value={email}
        onChangeText={(text) => {
          setEmail(text);
          setFieldErrors(({ email: _cleared, ...rest }) => rest);
        }}
        errorMessage={fieldErrors.email}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        keyboardType="email-address"
        textContentType="username"
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => passwordInput.current?.focus()}
      />
      <TextField
        ref={passwordInput}
        label="Password"
        value={password}
        onChangeText={(text) => {
          setPassword(text);
          setFieldErrors(({ password: _cleared, ...rest }) => rest);
        }}
        errorMessage={fieldErrors.password}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="current-password"
        textContentType="password"
        returnKeyType="go"
        onSubmitEditing={submit}
      />
      <Button variant="accent" isPending={pending} onPress={submit}>
        Sign in
      </Button>
      {/* A disclosure that makes no request, so it says nothing about which accounts exist. Reset
          links open on the web: the app has no reset screen. */}
      <View style={{ gap: spacing[200] }}>
        <Button
          variant="secondary"
          fillStyle="outline"
          accessibilityState={{ expanded: forgotOpen }}
          onPress={() => setForgotOpen((open) => !open)}
        >
          Forgot your password?
        </Button>
        {forgotOpen ? <Text>Ask an admin in your organisation for a password reset link.</Text> : null}
      </View>
    </FormScreen>
  );
}
