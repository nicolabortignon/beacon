import { Radio, Text, useTheme } from '@beacon/ui-native';
import { View } from 'react-native';
import { StackScroll } from '@/components/Screen';
import { SYSTEM_THEME_HINT, THEME_CHOICES } from '@/lib/themePreference';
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
        {/* The group's one name, read on both platforms just before the options (iOS doesn't read a label on the group). */}
        <Text variant="titleSm" accessibilityRole="header">
          Theme
        </Text>
        <View accessibilityRole="radiogroup">
          {THEME_CHOICES.map((choice) => (
            <Radio
              key={choice.value}
              label={choice.label}
              accessibilityHint={choice.hint}
              checked={choice.value === preference}
              onPress={() => setPreference(choice.value)}
            />
          ))}
        </View>
        {/* For sighted people; screen readers hear it as the System radio's hint instead. */}
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Text variant="meta">{SYSTEM_THEME_HINT}</Text>
        </View>
      </View>
    </StackScroll>
  );
}
