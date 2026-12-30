import { checkServer, type ServerHealth } from '@beacon/core';
import { Button, Text, TextField, useTheme } from '@beacon/ui-native';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, View } from 'react-native';
import { BrandTile } from '@/components/BrandTile';
import { Icon } from '@/components/Icon';
import { FormScreen } from '@/components/Screen';
import { connectToServer } from '@/lib/connectFlow';
import { addressForEditing } from '@/lib/serverAddress';
import { useSession } from '@/lib/session';

/** How long the "Connected" confirmation stays before moving on to sign-in. */
const CONFIRMATION_MS = 900;

export default function ConnectScreen() {
  const { colors, spacing } = useTheme();
  const router = useRouter();
  const session = useSession();
  const [address, setAddress] = useState(session.server !== null ? addressForEditing(session.server.url) : '');
  const [error, setError] = useState<string>();
  const [checking, setChecking] = useState(false);
  const [connected, setConnected] = useState<ServerHealth | null>(null);
  // Each attempt gets a number; editing the address or leaving the screen starts a new one, so a
  // late answer to an abandoned attempt is ignored instead of changing the session.
  const attempt = useRef(0);
  const continueTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(
    () => () => {
      attempt.current += 1;
      clearTimeout(continueTimer.current);
    },
    [],
  );

  const goToSignIn = () => {
    clearTimeout(continueTimer.current);
    if (router.canGoBack()) router.back();
    else router.replace('/sign-in');
  };

  const connect = async () => {
    if (checking || connected !== null) return;
    const current = ++attempt.current;
    setError(undefined);
    setChecking(true);
    const outcome = await connectToServer(address, {
      check: (url) => checkServer(url),
      save: session.connect,
      isCurrent: () => current === attempt.current,
    });
    if (outcome.kind === 'stale') return;
    setChecking(false);
    if (outcome.kind === 'error') {
      setError(outcome.message);
      return;
    }
    setConnected(outcome.health);
    // Queued, so VoiceOver finishes reading the button press instead of cutting this off.
    AccessibilityInfo.announceForAccessibilityWithOptions(`Connected to Beacon ${outcome.health.version}`, { queue: true });
    continueTimer.current = setTimeout(goToSignIn, CONFIRMATION_MS);
  };

  const onChangeAddress = (text: string) => {
    // Abandon any check in flight and any pending auto-continue for the previous address.
    attempt.current += 1;
    clearTimeout(continueTimer.current);
    setAddress(text);
    setError(undefined);
    setChecking(false);
    setConnected(null);
  };

  return (
    <FormScreen
      footer={
        <Text variant="metaSmall" tone="subdued" style={{ textAlign: 'center' }}>
          {`Beacon for ${Platform.OS === 'ios' ? 'iOS' : 'Android'} · version ${Constants.expoConfig?.version ?? 'unknown'}`}
        </Text>
      }
    >
      <BrandTile />
      <View style={{ gap: spacing[200] }}>
        <Text variant="headingLg">Connect to your organisation</Text>
        <Text tone="subdued">Enter your organisation's Beacon address. If you don't know it, ask your IT team.</Text>
      </View>
      <TextField
        label="Server address"
        placeholder="beacon.example.com"
        description="For example beacon.example.com or 192.168.1.20:8080"
        errorMessage={error}
        value={address}
        onChangeText={onChangeAddress}
        onSubmitEditing={connect}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="url"
        keyboardType="url"
        textContentType="URL"
        returnKeyType="go"
        enterKeyHint="go"
      />
      {connected !== null ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[100] }}>
          <Icon name="check" color={colors.positiveVisual} size={20} />
          <Text variant="metaStrong" tone="positive">{`Connected to Beacon ${connected.version}`}</Text>
        </View>
      ) : null}
      <Button variant="accent" isPending={checking} onPress={connected === null ? connect : goToSignIn}>
        {connected === null ? 'Connect' : 'Continue'}
      </Button>
    </FormScreen>
  );
}
