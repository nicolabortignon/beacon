import { Text, useTheme } from '@beacon/ui-native';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { Icon, type IconName } from './Icon';

export interface EmptyStateProps {
  icon: IconName;
  title: string;
  description: string;
  /** At most one action, per Spectrum's empty-state guidance. */
  children?: ReactNode;
}

/** Explains why a view is empty and what will appear there. */
export function EmptyState({ icon, title, description, children }: EmptyStateProps) {
  const { colors, spacing } = useTheme();
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing[200], paddingBottom: spacing[700] }}>
      <Icon name={icon} color={colors.gray[800]} size={48} />
      <Text variant="headingXs" style={{ textAlign: 'center', marginTop: spacing[100] }}>
        {title}
      </Text>
      <Text tone="subdued" style={{ textAlign: 'center', maxWidth: 320 }}>
        {description}
      </Text>
      {children !== undefined ? <View style={{ marginTop: spacing[300], alignSelf: 'stretch', alignItems: 'center' }}>{children}</View> : null}
    </View>
  );
}
