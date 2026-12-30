import { useTheme } from '@beacon/ui-native';
import { Stack } from 'expo-router';
import { useSession } from '@/lib/session';

/** Sign-in needs a server: without one, the connect screen is the only way in. */
export default function AuthLayout() {
  const { server } = useSession();
  const { colors } = useTheme();
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.backgroundBase } }}>
      <Stack.Protected guard={server !== null}>
        <Stack.Screen name="sign-in" />
      </Stack.Protected>
      <Stack.Screen name="connect" />
    </Stack>
  );
}
