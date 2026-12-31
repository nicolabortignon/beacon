import { useTheme } from '@beacon/ui-native';
import type { NativeStackNavigationOptions } from 'expo-router';
import { useMemo } from 'react';

/**
 * Native header for screens pushed over the tabs (People, profiles, settings): themed, with a
 * neutral back button, because accent blue is kept for each screen's primary action.
 */
export function usePushedScreenOptions(): NativeStackNavigationOptions {
  const theme = useTheme();
  return useMemo(() => {
    const { fontFamily, fontWeight, fontSize } = theme.textStyle('titleSm');
    return {
      headerShown: true,
      headerShadowVisible: false,
      headerStyle: { backgroundColor: theme.colors.backgroundBase },
      headerTintColor: theme.colors.neutralContent,
      headerTitleStyle: { fontFamily, fontWeight, fontSize, color: theme.colors.titleText },
      headerBackButtonDisplayMode: 'minimal',
      contentStyle: { backgroundColor: theme.colors.backgroundBase },
    };
  }, [theme]);
}
