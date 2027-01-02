import { ScreenToastRegion, ThemeProvider, ToastProvider, presentationCoversToasts, useClearToasts, useTheme, type FontFamilies } from '@beacon/ui-native';
import { useFonts } from 'expo-font';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider as NavigationThemeProvider, useIsFocused, type NativeStackNavigationOptions } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo, type ReactElement, type ReactNode } from 'react';
import { Platform, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { ActionSheetHost } from '@/components/ActionSheetHost';
import { ReportSheetHost } from '@/components/moderation/ReportSheet';
import { usePushedScreenOptions } from '@/components/navigation';
import { LiveUpdates } from '@/lib/live/LiveUpdates';
import { userActivity } from '@/lib/live/presenceActivity';
import { SessionProvider, useSession } from '@/lib/session';
import { statusBarStyleFor } from '@/lib/themePreference';
import { ThemePreferenceProvider, useThemePreference } from '@/lib/useThemePreference';
import { bundledFamilies, fontSources } from '@/theme/fonts';

SplashScreen.preventAutoHideAsync().catch(() => {
  // Already hidden (e.g. after a fast refresh); nothing to do.
});

const SYSTEM_FONTS: FontFamilies = {};

/** Any touch, anywhere, is input: presence (Betelgeuse) stays "in use" until 5 minutes without one. */
const noteInput = () => userActivity.note();

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts(fontSources);
  // If a font file fails to load, carry on with system fonts rather than blocking the app.
  const fonts = fontError === null ? bundledFamilies : SYSTEM_FONTS;
  return (
    <SafeAreaProvider>
      {/* Notes touches on their way down, whatever takes them; it draws nothing and takes none. */}
      <View style={{ flex: 1 }} onTouchStartCapture={noteInput}>
        <SessionProvider>
          {/* The realtime stream, while signed in: screens below take others' changes as they happen. */}
          <LiveUpdates>
            <ThemePreferenceProvider>
              <ThemedRoot fonts={fonts} fontsSettled={fontsLoaded || fontError !== null} />
            </ThemePreferenceProvider>
          </LiveUpdates>
        </SessionProvider>
      </View>
    </SafeAreaProvider>
  );
}

/** The person's theme (Options) over the device's: Light or Dark, or undefined for System. */
function ThemedRoot({ fonts, fontsSettled }: { fonts: FontFamilies; fontsSettled: boolean }) {
  const { colorScheme } = useThemePreference();
  return (
    <ThemeProvider colorScheme={colorScheme} fonts={fonts}>
      <Toasts>
        <ActionSheetHost>
          <ReportSheetHost>
            <RootNavigator fontsSettled={fontsSettled} />
          </ReportSheetHost>
        </ActionSheetHost>
      </Toasts>
    </ThemeProvider>
  );
}

/** Toasts for every screen (`useShowToast`), clear of the safe areas; the tabs keep them above the tab bar. */
function Toasts({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <ToastProvider insets={insets}>
      <ClearToastsOnSignOut />
      {children}
    </ToastProvider>
  );
}

/**
 * A screen iOS presents as a modal (compose) is drawn over the root view and its toasts, so it shows
 * them itself while it's on show, and the root region stands down. Other screens are left as they are.
 */
function modalScreenLayout({ children, options }: { children: ReactElement; options: NativeStackNavigationOptions }) {
  return presentationCoversToasts(options.presentation, Platform.OS) ? <ModalScreenToasts>{children}</ModalScreenToasts> : children;
}

function ModalScreenToasts({ children }: { children: ReactNode }) {
  const focused = useIsFocused();
  return <ScreenToastRegion active={focused}>{children}</ScreenToastRegion>;
}

/**
 * Signing out closes every toast, and so does the session ending any other way (the server rejected
 * it): nothing said to one person stays for the next.
 */
function ClearToastsOnSignOut() {
  const { signedIn } = useSession();
  const clearToasts = useClearToasts();
  useEffect(() => {
    if (!signedIn) clearToasts();
  }, [signedIn, clearToasts]);
  return null;
}

function RootNavigator({ fontsSettled }: { fontsSettled: boolean }) {
  const session = useSession();
  const themePreference = useThemePreference();
  const theme = useTheme();
  const pushed = usePushedScreenOptions();
  // The cached theme is read before the splash screen hides, so the app never opens in the wrong one.
  const ready = fontsSettled && session.ready && themePreference.ready;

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
      {/* Follows the theme in use, which may not be the device's. */}
      <StatusBar style={statusBarStyleFor(theme.colorScheme)} />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: theme.colors.backgroundBase } }} screenLayout={modalScreenLayout}>
        {/* Every signed-in screen is listed here, so signing out (or a rejected token) removes them all. */}
        <Stack.Protected guard={session.signedIn}>
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="settings/profile" options={{ ...pushed, title: 'Edit profile' }} />
          <Stack.Screen name="settings/security" options={{ ...pushed, title: 'Signed-in devices' }} />
          <Stack.Screen name="settings/password" options={{ ...pushed, title: 'Change password' }} />
          <Stack.Screen name="settings/options" options={{ ...pushed, title: 'Options' }} />
          <Stack.Screen name="saved" options={{ ...pushed, title: 'Saved' }} />
          <Stack.Screen name="people/index" options={{ ...pushed, title: 'People' }} />
          <Stack.Screen name="people/[id]" options={{ ...pushed, title: 'Profile' }} />
          <Stack.Screen name="people/org-chart/index" options={{ ...pushed, title: 'Org chart' }} />
          <Stack.Screen name="people/org-chart/[id]" options={{ ...pushed, title: 'Org chart' }} />
          <Stack.Screen name="groups/new" options={{ ...pushed, title: 'New group' }} />
          <Stack.Screen name="groups/[id]/index" options={{ ...pushed, title: 'Group' }} />
          <Stack.Screen name="groups/[id]/edit" options={{ ...pushed, title: 'Edit group' }} />
          <Stack.Screen name="groups/[id]/requests" options={{ ...pushed, title: 'Join requests' }} />
          <Stack.Screen name="groups/[id]/add-members" options={{ ...pushed, title: 'Add people' }} />
          <Stack.Screen name="posts/[id]" options={{ ...pushed, title: 'Post' }} />
          <Stack.Screen name="posts/[id]/reactions" options={{ ...pushed, title: 'Reactions' }} />
          <Stack.Screen name="posts/[id]/seen-by" options={{ ...pushed, title: 'Seen by' }} />
          <Stack.Screen name="posts/[id]/voters" options={{ ...pushed, title: 'Voters' }} />
          <Stack.Screen name="comments/[id]/reactions" options={{ ...pushed, title: 'Reactions' }} />
          <Stack.Screen name="hashtags/[tag]" options={{ ...pushed, title: 'Hashtag' }} />
          <Stack.Screen name="search" options={{ ...pushed, title: 'Search' }} />
          <Stack.Screen name="chat/new" options={{ ...pushed, title: 'New chat' }} />
          <Stack.Screen name="chat/[id]" options={{ ...pushed, title: 'Chat' }} />
          <Stack.Screen name="chat/[id]/people" options={{ ...pushed, title: 'People' }} />
          <Stack.Screen name="chat/[id]/reactions" options={{ ...pushed, title: 'Reactions' }} />
          <Stack.Screen name="chat/[id]/add-people" options={{ ...pushed, title: 'Add people' }} />
          <Stack.Screen name="announcements/index" options={{ ...pushed, title: 'Announcements' }} />
          <Stack.Screen name="announcements/new" options={{ ...pushed, title: 'Make an announcement' }} />
          <Stack.Screen name="announcements/[id]" options={{ ...pushed, title: 'Announcement' }} />
          {/* Slides up and isn't swiped away, so a half-written post is only left through Cancel. */}
          <Stack.Screen name="compose" options={{ ...pushed, title: 'New post', presentation: 'fullScreenModal', gestureEnabled: false }} />
        </Stack.Protected>
        <Stack.Protected guard={!session.signedIn}>
          <Stack.Screen name="(auth)" />
        </Stack.Protected>
      </Stack>
    </NavigationThemeProvider>
  );
}
