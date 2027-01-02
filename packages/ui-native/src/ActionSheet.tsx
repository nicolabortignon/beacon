// Rows follow S2's `MenuItem` (`Menu.tsx` in @react-spectrum/s2 1.9.0): a checkmark column when the
// sheet chooses between options, an icon, the label and a description. S2 gap: S2 1.9.0 has no tray
// (`Popover.tsx`: "TODO: add tray back in") and its menus are web popovers, so this draws the rows in
// the kit's `Tray`. The negative label for `destructive` and the separate Cancel button follow iOS
// action sheets (audit N51), as S2's menu has no destructive item. No sections or submenus yet.

import { useEffect, useState } from 'react';
import { Pressable, Text as NativeText, View } from 'react-native';
import { Button } from './Button';
import { focusRingStyle, useFocusRing } from './focusRing';
import { Glyph } from './Glyph';
import { Text } from './Text';
import { useTheme } from './theme';
import { Tray } from './Tray';
import { actionRowAccessibility, actionRowColors, actionRowDetailColors, actionSheetHasSelection, createDeferredAction, type ActionSheetAction } from './trayModel';

export type { ActionSheetAction } from './trayModel';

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
  /**
   * Called once the sheet has closed and gone, after any chosen action has run, whether or not one
   * was chosen: the place to move focus back to what opened it.
   */
  onDismiss?: () => void;
}

/**
 * A tray of actions about one subject, in place of a popover menu: a post's "More" menu, a member's
 * role actions. Or a choice between options, each row saying whether it's selected: a `Picker`'s
 * list. Choosing an action closes the sheet and runs it once the sheet has gone, exactly once however
 * often it's tapped. Keep the sheet mounted and drive it with `visible`, so it can animate out; if
 * it's unmounted first, a chosen action still runs, on the next tick.
 */
export function ActionSheet({ visible, title, message, actions, cancelLabel = 'Cancel', onClose, bottomInset, onDismiss }: ActionSheetProps) {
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
  const hasSelection = actionSheetHasSelection(actions);

  return (
    <Tray
      visible={visible && !closing}
      onClose={onClose}
      onDismiss={() => {
        setClosing(false);
        chosen.run();
        onDismiss?.();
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
        <ActionRow key={action.key} action={action} hasSelection={hasSelection} onChoose={choose} />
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
  /** The sheet chooses between options, so every row keeps the checkmark's column. */
  hasSelection: boolean;
  onChoose: (action: ActionSheetAction) => void;
}

/**
 * A full-width row at least as tall as the touch target, laid out as S2's menu item: the checkmark
 * (in a sheet of options), the icon, then the label with its description under it. The checkmark and
 * icon are a line tall (S2's `1lh`), so they sit on the label's first line when it wraps. Pressed rows
 * turn grey like list rows, and keyboard focus draws S2's ring just inside the row (the tray clips
 * anything outside it).
 */
function ActionRow({ action, hasSelection, onChoose }: ActionRowProps) {
  const theme = useTheme();
  const { spacing } = theme;
  const { focusVisible, focusProps } = useFocusRing();
  const destructive = action.destructive === true;
  const disabled = action.disabled === true;
  const a11y = actionRowAccessibility(action);
  const labelStyle = theme.textStyle('ui', 500);
  const lineHeight = labelStyle.lineHeight ?? theme.type.ui.lineHeight;
  const hasDescription = action.description !== undefined && action.description.trim() !== '';
  return (
    <Pressable
      accessibilityRole={a11y.role}
      accessibilityLabel={a11y.label}
      accessibilityHint={a11y.hint}
      accessibilityState={a11y.state}
      disabled={disabled}
      onPress={() => onChoose(action)}
      {...focusProps}
      style={({ pressed }) => [
        {
          justifyContent: 'center',
          minHeight: theme.minTouchTarget,
          paddingHorizontal: spacing[400],
          paddingVertical: spacing[200],
          backgroundColor: actionRowColors(theme.colors, { destructive, disabled, pressed }).background,
        },
        focusRingStyle(theme.colors, focusVisible, 'inside'),
      ]}
    >
      {({ pressed }) => {
        const { label: labelColor } = actionRowColors(theme.colors, { destructive, disabled, pressed });
        const detail = actionRowDetailColors(theme.colors, { disabled, pressed });
        return (
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing[200] }}>
            {hasSelection ? (
              <View style={{ width: lineHeight, height: lineHeight, alignItems: 'center', justifyContent: 'center' }}>
                {action.isSelected === true ? <Glyph name="check" color={detail.checkmark} size={lineHeight} /> : null}
              </View>
            ) : null}
            {action.icon !== undefined ? (
              <View style={{ minWidth: lineHeight, height: lineHeight, alignItems: 'center', justifyContent: 'center' }}>
                {action.icon({ color: labelColor, size: lineHeight })}
              </View>
            ) : null}
            <View style={{ flex: 1, gap: spacing[50] }}>
              {/* No line limit: labels wrap at large Dynamic Type sizes. */}
              <NativeText style={[labelStyle, { color: labelColor }]}>{action.label}</NativeText>
              {hasDescription ? (
                <Text variant="meta" style={{ color: detail.description }}>
                  {action.description}
                </Text>
              ) : null}
            </View>
          </View>
        );
      }}
    </Pressable>
  );
}
