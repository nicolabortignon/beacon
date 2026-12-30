import { Text, useTheme } from '@beacon/ui-native';
import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/** Readable column width on tablets. */
const MAX_CONTENT_WIDTH = 520;

/** A tab screen: large title at the top, content below, on the base background. */
export function Screen({ title, children }: { title: string; children: ReactNode }) {
  const { colors, spacing } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: colors.backgroundBase,
        paddingTop: insets.top + spacing[300],
        paddingHorizontal: spacing[400],
      }}
    >
      <View style={{ flex: 1, width: '100%', maxWidth: MAX_CONTENT_WIDTH, alignSelf: 'center' }}>
        <Text variant="headingLg">{title}</Text>
        <View style={{ flex: 1 }}>{children}</View>
      </View>
    </View>
  );
}

/** A form screen that scrolls and stays clear of the keyboard. */
export function FormScreen({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  const { colors, spacing } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.backgroundBase }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          flexGrow: 1,
          paddingTop: insets.top + spacing[700],
          paddingBottom: insets.bottom + spacing[400],
          paddingHorizontal: spacing[400],
        }}
      >
        <View style={{ flexGrow: 1, width: '100%', maxWidth: MAX_CONTENT_WIDTH, alignSelf: 'center', gap: spacing[400] }}>
          {children}
          {footer !== undefined ? <View style={{ marginTop: 'auto', paddingTop: spacing[400] }}>{footer}</View> : null}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
