import { checkServer, normalizeServerUrl, type ServerHealth } from '@beacon/core';
import { Button, Text, TextField, useTheme } from '@beacon/ui-native';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, View } from 'react-native';
import { BrandTile } from '@/components/BrandTile';
import { Icon } from '@/components/Icon';
import { FormScreen } from '@/components/Screen';
import { serverCheckErrorMessage, serverUrlErrorMessage } from '@/lib/messages';
import { displayHost, useSession } from '@/lib/session';

/** How long the "Connected" confirmation stays before moving on to sign-in. */
const CONFIRMATION_MS = 900;

export default function ConnectScreen() {
  const { colors, spacing } = useTheme();
  const router = useRouter();
  const session = useSession();
  const [address, setAddress] = useState(session.server !== null ? displayHost(session.server.url) : '');
  const [error, setError] = useState<string>();
  const [checking, setChecking] = useState(false);
  const [connected, setConnected] = useState<ServerHealth | null>(null);
  // Ignores answers to an earlier attempt once the address has changed.
  const attempt = useRef(0);
  const continueTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(continueTimer.current), []);

  const goToSignIn = () => {
    clearTimeout(continueTimer.current);
    if (router.canGoBack()) router.back();
    else router.replace('/sign-in');
  };

  const connect = async () => {
    if (checking || connected !== null) return;
    const normalized = normalizeServerUrl(address);
    if (!normalized.ok) {
      setError(serverUrlErrorMessage(normalized.error));
      return;
    }
    const current = ++attempt.current;
    setError(undefined);
    setChecking(true);
    const result = await checkServer(normalized.url);
    if (current !== attempt.current) return;
    if (!result.ok) {
      setChecking(false);
      setError(serverCheckErrorMessage(result.error));
      return;
    }
    try {
      await session.connect({ url: normalized.url, version: result.health.version });
    } catch {
      setChecking(false);
      setError("Couldn't save the server address on this device. Try again.");
      return;
    }
    setChecking(false);
    setConnected(result.health);
    AccessibilityInfo.announceForAccessibility(`Connected to Beacon ${result.health.version}`);
    continueTimer.current = setTimeout(goToSignIn, CONFIRMATION_MS);
  };

  const onChangeAddress = (text: string) => {
    attempt.current += 1;
    setAddress(text);
    setError(undefined);
    setChecking(false);
  };

  return (
    <FormScreen
      footer={
        <Text variant="metaSmall" tone="subdued" style={{ textAlign: 'center' }}>
          {`Beacon for ${Constants.platform?.ios !== undefined ? 'iOS' : 'Android'} · version ${Constants.expoConfig?.version ?? 'unknown'}`}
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
        <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[100] }}>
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
