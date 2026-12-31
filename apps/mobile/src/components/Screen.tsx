import { Text, useTheme } from '@beacon/ui-native';
import type { ComponentRef, ReactNode, Ref } from 'react';
import { KeyboardAvoidingView, Platform, RefreshControl, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/** Readable column width on tablets. */
const MAX_CONTENT_WIDTH = 520;

interface TitleProps {
  title: string;
  /** Icon buttons at the end of the title row, e.g. a shortcut to People. */
  headerAction?: ReactNode;
}

function TitleRow({ title, headerAction }: TitleProps) {
  const { spacing } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[200] }}>
      <Text variant="headingLg" style={{ flex: 1 }}>
        {title}
      </Text>
      {headerAction}
    </View>
  );
}

/** A tab screen: large title at the top, content below, on the base background. */
export function Screen({ title, headerAction, children }: TitleProps & { children: ReactNode }) {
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
        <TitleRow title={title} headerAction={headerAction} />
        <View style={{ flex: 1 }}>{children}</View>
      </View>
    </View>
  );
}

interface RefreshProps {
  /** Shows the pull-to-refresh spinner. */
  refreshing?: boolean;
  /** Enables pull to refresh. */
  onRefresh?: () => void;
}

function useRefreshControl({ refreshing = false, onRefresh }: RefreshProps) {
  const { colors } = useTheme();
  if (onRefresh === undefined) return undefined;
  return (
    <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.neutralSubduedContent} colors={[colors.neutralContent]} />
  );
}

/** A tab screen whose content scrolls under the large title, with optional pull to refresh. */
export function ScrollScreen({ title, headerAction, children, ...refresh }: TitleProps & RefreshProps & { children: ReactNode }) {
  const { colors, spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const refreshControl = useRefreshControl(refresh);
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.backgroundBase }}
      contentContainerStyle={{ paddingTop: insets.top + spacing[300], paddingBottom: spacing[700], paddingHorizontal: spacing[400] }}
      refreshControl={refreshControl}
    >
      <View style={{ width: '100%', maxWidth: MAX_CONTENT_WIDTH, alignSelf: 'center', gap: spacing[500] }}>
        <TitleRow title={title} headerAction={headerAction} />
        {children}
      </View>
    </ScrollView>
  );
}

/**
 * Content of a screen pushed onto the stack, under its native header: scrolls, stays clear of the
 * keyboard and the home indicator, with optional pull to refresh.
 */
export function StackScroll({
  children,
  scrollRef,
  ...refresh
}: RefreshProps & {
  children: ReactNode;
  /** For screens that scroll to something, such as the first field with an error. */
  scrollRef?: Ref<ComponentRef<typeof ScrollView>>;
}) {
  const { colors, spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const refreshControl = useRefreshControl(refresh);
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.backgroundBase }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        ref={scrollRef}
        keyboardShouldPersistTaps="handled"
        contentInsetAdjustmentBehavior="automatic"
        refreshControl={refreshControl}
        contentContainerStyle={{ paddingTop: spacing[300], paddingBottom: insets.bottom + spacing[500], paddingHorizontal: spacing[400] }}
      >
        <View style={{ width: '100%', maxWidth: MAX_CONTENT_WIDTH, alignSelf: 'center', gap: spacing[500] }}>{children}</View>
      </ScrollView>
    </KeyboardAvoidingView>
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
