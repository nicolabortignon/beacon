import { checkServer } from '@beacon/core';
import { Button, Text, TextField, useTheme } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { BrandTile } from '@/components/BrandTile';
import { FormScreen } from '@/components/Screen';
import { displayHost } from '@/lib/serverAddress';
import { useSession } from '@/lib/session';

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

// Placeholder: accounts and sessions arrive in 0.0.2. Until then the form opens the app shell.
export default function SignInScreen() {
  const { spacing } = useTheme();
  const router = useRouter();
  const { server, signIn } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const serverLabel = useServerLabel(server?.url ?? '', server?.version);

  if (server === null) return null;

  return (
    <FormScreen
      footer={
        <Button variant="secondary" fillStyle="outline" onPress={() => router.push('/connect')}>
          Change server
        </Button>
      }
    >
      <BrandTile />
      <View style={{ gap: spacing[100] }}>
        <Text variant="headingLg">Sign in</Text>
        <Text variant="meta">{serverLabel}</Text>
      </View>
      <TextField
        label="Email"
        value={email}
        onChangeText={setEmail}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        keyboardType="email-address"
        textContentType="username"
        returnKeyType="next"
      />
      <TextField
        label="Password"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoComplete="current-password"
        textContentType="password"
        returnKeyType="go"
        onSubmitEditing={signIn}
      />
      <Button variant="accent" onPress={signIn}>
        Sign in
      </Button>
      <Text variant="meta" tone="subdued">
        Accounts aren't available in this preview yet, so signing in opens the app without checking your details.
      </Text>
    </FormScreen>
  );
}
