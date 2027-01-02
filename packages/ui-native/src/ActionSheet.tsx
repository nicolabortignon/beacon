import { useEffect, useState } from 'react';
import { Pressable, Text as NativeText, View } from 'react-native';
import { Button } from './Button';
import { focusRingStyle, useFocusRing } from './focusRing';
import { Text } from './Text';
import { useTheme } from './theme';
import { Tray } from './Tray';
import { actionRowColors, createDeferredAction } from './trayModel';

export interface ActionSheetAction {
  /** Unique within the sheet. */
  key: string;
  /** A verb phrase in sentence case, e.g. "Delete post". */
  label: string;
  /** Shows the label in the negative colour, for actions that delete or remove something. */
  destructive?: boolean;
  disabled?: boolean;
  /** What happens, when the label doesn't say it all, e.g. "Asks you to confirm first". */
  accessibilityHint?: string;
  /** Runs once the sheet has closed and gone, so it can show an alert or navigate. */
  onPress: () => void;
}

export interface ActionSheetProps {
  visible: boolean;
  /** The subject, e.g. "Ada Lovelace". */
  title?: string;
  message?: string;
  actions: readonly ActionSheetAction[];
  /** Defaults to "Cancel". */
  cancelLabel?: string;
  /**
   * Called whenever the sheet should close: Cancel, the scrim, Android Back, the VoiceOver escape
   * gesture, and as soon as an action is chosen. Set `visible` to false here. Closing without a
   * choice runs no action.
   */
  onClose: () => void;
  /** Bottom safe-area inset from the app (ui-native doesn't depend on react-native-safe-area-context). */
  bottomInset?: number;
}

/**
 * A tray of actions about one subject, in place of a popover menu: a post's "More" menu, a member's
 * role actions. Choosing an action closes the sheet and runs it once the sheet has gone, exactly
 * once however often it's tapped. Keep the sheet mounted and drive it with `visible`, so it can
 * animate out; if it's unmounted first, a chosen action still runs, on the next tick.
 */
export function ActionSheet({ visible, title, message, actions, cancelLabel = 'Cancel', onClose, bottomInset }: ActionSheetProps) {
  const { spacing } = useTheme();
  const [chosen] = useState(() => createDeferredAction<ActionSheetAction>());
  // Hides the sheet as soon as an action is chosen, without waiting for `visible` to change.
  const [closing, setClosing] = useState(false);

  // An action chosen just before the sheet was unmounted still runs.
  useEffect(
    () => () => {
      if (chosen.pending) setTimeout(() => chosen.run(), 0);
    },
    [chosen],
  );

  const choose = (action: ActionSheetAction) => {
    // Rows stay reachable by screen readers while the sheet leaves; they choose nothing then.
    if (!visible || !chosen.choose(action)) return;
    setClosing(true);
    onClose();
  };

  const hasTitle = title !== undefined && title !== '';
  const hasMessage = message !== undefined && message !== '';

  return (
    <Tray
      visible={visible && !closing}
      onClose={onClose}
      onDismiss={() => {
        setClosing(false);
        chosen.run();
      }}
      bottomInset={bottomInset}
    >
      {hasTitle || hasMessage ? (
        <View style={{ gap: spacing[75], paddingHorizontal: spacing[400], paddingVertical: spacing[200] }}>
          {hasTitle ? (
            <Text variant="titleSm" accessibilityRole="header">
              {title}
            </Text>
          ) : null}
          {hasMessage ? <Text tone="subdued">{message}</Text> : null}
        </View>
      ) : null}
      {actions.map((action) => (
        <ActionRow key={action.key} action={action} onChoose={choose} />
      ))}
      <View style={{ paddingHorizontal: spacing[400], paddingTop: spacing[200] }}>
        <Button variant="secondary" onPress={onClose}>
          {cancelLabel}
        </Button>
      </View>
    </Tray>
  );
}

interface ActionRowProps {
  action: ActionSheetAction;
  onChoose: (action: ActionSheetAction) => void;
}

/**
 * A full-width row at least as tall as the touch target; pressed rows turn grey like list rows, and
 * keyboard focus draws S2's ring just inside the row (the tray clips anything outside it).
 */
function ActionRow({ action, onChoose }: ActionRowProps) {
  const theme = useTheme();
  const { focusVisible, focusProps } = useFocusRing();
  const destructive = action.destructive === true;
  const disabled = action.disabled === true;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={action.label}
      accessibilityHint={action.accessibilityHint}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => onChoose(action)}
      {...focusProps}
      style={({ pressed }) => [
        {
          justifyContent: 'center',
          minHeight: theme.minTouchTarget,
          paddingHorizontal: theme.spacing[400],
          paddingVertical: theme.spacing[200],
          backgroundColor: actionRowColors(theme.colors, { destructive, disabled, pressed }).background,
        },
        focusRingStyle(theme.colors, focusVisible, 'inside'),
      ]}
    >
      {({ pressed }) => (
        // No line limit: labels wrap at large Dynamic Type sizes.
        <NativeText style={[theme.textStyle('ui', 500), { color: actionRowColors(theme.colors, { destructive, disabled, pressed }).label }]}>
          {action.label}
        </NativeText>
      )}
    </Pressable>
  );
}
