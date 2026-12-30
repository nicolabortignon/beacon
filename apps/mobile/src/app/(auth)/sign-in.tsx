import { checkServer } from '@beacon/core';
import { Button, InlineAlert, Text, TextField, useTheme } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { View, type TextInput } from 'react-native';
import { BrandTile } from '@/components/BrandTile';
import { FormScreen } from '@/components/Screen';
import { submitSignIn } from '@/lib/forms';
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

const SESSION_ENDED: ErrorMessage = { title: 'Your session has ended', detail: 'Sign in again to continue.' };

export default function SignInScreen() {
  const { spacing } = useTheme();
  const router = useRouter();
  const { server, signIn, signedOutReason } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<SignInField>>({});
  const [alert, setAlert] = useState<ErrorMessage | null>(null);
  const [pending, setPending] = useState(false);
  const passwordInput = useRef<ComponentRef<typeof TextInput>>(null);
  const serverLabel = useServerLabel(server?.url ?? '', server?.version);

  if (server === null) return null;

  const submit = async () => {
    if (pending) return;
    setPending(true);
    setAlert(null);
    const outcome = await submitSignIn({ email, password }, signIn);
    // Signed in: the navigator replaces this screen with the app.
    if (outcome.kind === 'signed-in') return;
    setPending(false);
    if (outcome.kind === 'cancelled') return;
    setFieldErrors(outcome.fieldErrors);
    setAlert(outcome.alert);
  };

  // One message at a time: a sign-in error replaces the "session ended" notice.
  const notice = alert ?? (signedOutReason === 'expired' ? SESSION_ENDED : null);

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
        // Neutral for the notice, so the Sign in button stays the only accent on the screen.
        <InlineAlert variant={alert !== null ? 'negative' : 'neutral'} title={notice.title}>
          {notice.detail}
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
    </FormScreen>
  );
}
