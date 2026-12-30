import { ThemeProvider, useTheme, type FontFamilies } from '@beacon/ui-native';
import { useFonts } from 'expo-font';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider as NavigationThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { usePushedScreenOptions } from '@/components/navigation';
import { SessionProvider, useSession } from '@/lib/session';
import { bundledFamilies, fontSources } from '@/theme/fonts';

SplashScreen.preventAutoHideAsync().catch(() => {
  // Already hidden (e.g. after a fast refresh); nothing to do.
});

const SYSTEM_FONTS: FontFamilies = {};

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts(fontSources);
  // If a font file fails to load, carry on with system fonts rather than blocking the app.
  const fonts = fontError === null ? bundledFamilies : SYSTEM_FONTS;
  return (
    <SafeAreaProvider>
      <ThemeProvider fonts={fonts}>
        <SessionProvider>
          <RootNavigator fontsSettled={fontsLoaded || fontError !== null} />
        </SessionProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

function RootNavigator({ fontsSettled }: { fontsSettled: boolean }) {
  const session = useSession();
  const theme = useTheme();
  const pushed = usePushedScreenOptions();
  const ready = fontsSettled && session.ready;

  useEffect(() => {
    if (ready) SplashScreen.hide();
  }, [ready]);

  const navigationTheme = useMemo(() => {
    const base = theme.colorScheme === 'dark' ? DarkTheme : DefaultTheme;
    const { colors } = theme;
    return {
      ...base,
      colors: {
        ...base.colors,
        // Selection and navigation stay neutral; accent blue is kept for the primary action.
        primary: colors.neutralContent,
        background: colors.backgroundBase,
        card: colors.backgroundLayer1,
        text: colors.bodyText,
        border: colors.gray[200],
        notification: colors.negativeBackground,
      },
    };
  }, [theme]);

  if (!ready) return null;

  return (
    <NavigationThemeProvider value={navigationTheme}>
      <StatusBar style="auto" />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: theme.colors.backgroundBase } }}>
        {/* Every signed-in screen is listed here, so signing out (or a rejected token) removes them all. */}
        <Stack.Protected guard={session.signedIn}>
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="settings/profile" options={{ ...pushed, title: 'Edit profile' }} />
          <Stack.Screen name="settings/security" options={{ ...pushed, title: 'Signed-in devices' }} />
          <Stack.Screen name="people/index" options={{ ...pushed, title: 'People' }} />
          <Stack.Screen name="people/[id]" options={{ ...pushed, title: 'Profile' }} />
        </Stack.Protected>
        <Stack.Protected guard={!session.signedIn}>
          <Stack.Screen name="(auth)" />
        </Stack.Protected>
      </Stack>
    </NavigationThemeProvider>
  );
}
