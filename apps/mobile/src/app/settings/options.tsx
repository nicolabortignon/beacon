import { Radio, Text, useTheme } from '@beacon/ui-native';
import { View } from 'react-native';
import { StackScroll } from '@/components/Screen';
import { THEME_CHOICES } from '@/lib/themePreference';
import { useThemePreference } from '@/lib/useThemePreference';

/**
 * Options (the web app's /settings/options): the theme, System, Light or Dark. A choice applies at
 * once and is saved for every device the person uses. Pushed from the Me tab.
 */
export default function OptionsScreen() {
  const { preference, setPreference } = useThemePreference();
  const { spacing } = useTheme();
  return (
    <StackScroll>
      <View style={{ gap: spacing[100] }}>
        {/* The group's label: read just before the options, and named on the group for platforms that read it. */}
        <Text variant="titleSm" accessibilityRole="header">
          Theme
        </Text>
        <View accessibilityRole="radiogroup" accessibilityLabel="Theme">
          {THEME_CHOICES.map((choice) => (
            <Radio key={choice.value} label={choice.label} checked={choice.value === preference} onPress={() => setPreference(choice.value)} />
          ))}
        </View>
        <Text variant="meta">System follows your device's setting.</Text>
      </View>
    </StackScroll>
  );
}
