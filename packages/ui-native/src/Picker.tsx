// S2's Picker (`Picker.tsx` in @react-spectrum/s2 1.9.0), rebuilt on React Native.
//
// - S2 gap: S2's Picker is a React Aria `Select` whose list is a web popover; S2's components don't
//   run on React Native, and S2 1.9.0 has no tray (`Popover.tsx`: "TODO: add tray back in"), where
//   Spectrum turns popovers into trays on phones. Considered: the kit's `RadioGroup` (the right choice
//   for up to five options that are all worth seeing; a picker is for longer lists, or where there's
//   no room); `SegmentedControl` (switches views, not values); the platform pickers (an iOS wheel, an
//   Android dialog: neither is Spectrum or themed, and each is a new dependency).
// - Composes: a field-like button, then the kit's `ActionSheet` (its `Tray`) with S2 menu rows and a
//   checkmark on the chosen option; `FieldHelpText` under the field; `useFocusRing`.
// - Tokens: S2's picker button (gray-100 fill, gray-200 while pressed or open, the disabled fill, a 2px
//   negative border while invalid, `cornerRadius.medium`, the fields' `fieldPadding`); the label and
//   value in `ui` (Switzer 17), help text and option descriptions in `meta` (Geist Mono 12); the
//   accent checkmark, as S2's menus draw it.
// - Behaviour: the button is named by its label and value ("Department, Engineering") with the hint
//   "Opens a list of options", and is at least a touch target tall, with S2's focus ring. An option's
//   `shortLabel` stands in for its label in the field ("All" for "All departments"; a Beacon addition,
//   for two pickers side by side on a phone). The tray is titled with the label; each option is a
//   radio button, selected or not. Choosing one closes the tray and reports it once the tray has gone;
//   Cancel, the scrim, Back and the escape gesture close it without a change. Either way focus goes
//   back to the button. A new error message is read out.
// - Not yet: multiple selection, sections, the quiet style, sizes, a loading state and typeahead; the
//   press-in scale (audit N16). The value wraps at large text sizes, where S2 truncates it (N50).
// - Exit: a React Spectrum for native, or an S2 tray, would replace it.

import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { AccessibilityInfo, Pressable, View, type StyleProp, type ViewStyle } from 'react-native';
import { ActionSheet } from './ActionSheet';
import { FieldHelpText, useAnnouncedError } from './FieldHelpText';
import { fieldPadding } from './fieldModel';
import { focusRingStyle, useFocusRing } from './focusRing';
import { Glyph } from './Glyph';
import {
  pickerAccessibilityHint,
  pickerAccessibilityLabel,
  pickerActions,
  pickerFieldHelp,
  pickerSelectedItem,
  pickerShowsErrorIcon,
  pickerTriggerColors,
  pickerValue,
  type PickerItem,
} from './pickerModel';
import { Text } from './Text';
import { useTheme } from './theme';

export type { PickerItem } from './pickerModel';

export interface PickerProps<K extends string> {
  /** Shown above the field and in the tray's title, and names the field, e.g. "Department". Sentence case, no colon. */
  label: string;
  /** The options, in order; an "All …" option, when there is one, goes first. */
  items: readonly PickerItem<K>[];
  /** The chosen option's `id`, or null before anything is chosen. */
  selectedKey: K | null;
  /** Called with the option chosen, once the tray has gone; not called when the same option is chosen again. */
  onSelectionChange: (key: K) => void;
  /** Shown while nothing is chosen. Defaults to S2's "Select…". */
  placeholder?: string;
  /** Help under the field, in Geist Mono. Replaced by `errorMessage` while the field is invalid. */
  description?: string;
  /** Says how to fix the choice, e.g. "Choose a reason." An error message puts the field in its invalid state unless `isInvalid` says otherwise. */
  errorMessage?: string;
  /** S2's `isInvalid`: a negative border and S2's alert icon. */
  isInvalid?: boolean;
  isDisabled?: boolean;
  /** Adds S2's asterisk after the label, and "(required)" to what screen readers hear. */
  isRequired?: boolean;
  /** Bottom safe-area inset from the app, for the tray (ui-native doesn't depend on react-native-safe-area-context). */
  bottomInset?: number;
  style?: StyleProp<ViewStyle>;
}

/**
 * Spectrum 2's picker, for choosing one of a list of options without typing (a directory filter by
 * department): a field-like button showing the label above, the chosen option or a placeholder, and a
 * chevron, which opens a tray listing the options with a checkmark on the chosen one.
 */
export function Picker<K extends string>({
  label,
  items,
  selectedKey,
  onSelectionChange,
  placeholder,
  description,
  errorMessage,
  isInvalid,
  isDisabled = false,
  isRequired = false,
  bottomInset,
  style,
}: PickerProps<K>) {
  const theme = useTheme();
  const { colors, spacing } = theme;
  const { focusVisible, focusProps } = useFocusRing();
  const [open, setOpen] = useState(false);
  const trigger = useRef<ComponentRef<typeof Pressable>>(null);
  // Counts the times the tray has gone, so each one moves focus back to the button.
  const [dismissals, setDismissals] = useState(0);

  const { invalid, help } = pickerFieldHelp({ description, errorMessage, isInvalid });
  useAnnouncedError(invalid ? errorMessage : undefined);
  const selected = pickerSelectedItem(items, selectedKey);
  const value = pickerValue(items, selectedKey, placeholder);
  const showErrorIcon = pickerShowsErrorIcon({ invalid, disabled: isDisabled });

  // A field disabled while its tray is open closes it, and doesn't reopen it when enabled again.
  useEffect(() => {
    if (isDisabled) setOpen(false);
  }, [isDisabled]);

  // Once the tray has gone, focus goes back to the button: the keyboard's (Android), and the screen
  // reader's, which then reads the new value.
  useEffect(() => {
    if (dismissals === 0) return;
    const node = trigger.current;
    if (node === null) return;
    node.focus?.();
    AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
  }, [dismissals]);

  const textStyle = theme.textStyle('ui');
  const lineHeight = textStyle.lineHeight ?? theme.type.ui.lineHeight;
  const border = theme.borderWidth[200];
  const padding = fieldPadding(theme.minTouchTarget, lineHeight, border);
  const labelColor = isDisabled ? colors.disabledContent : colors.neutralSubduedContent;

  return (
    <View style={[{ gap: spacing[85], alignSelf: 'stretch' }, style]}>
      {/* The button carries the label for screen readers, so the visible one is hidden from them. */}
      <View aria-hidden style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing[50] }}>
        <Text variant="ui" style={{ flexShrink: 1, color: labelColor }}>
          {label}
        </Text>
        {isRequired ? <Glyph name="asterisk" color={labelColor} size={lineHeight} /> : null}
      </View>
      <Pressable
        ref={trigger}
        accessibilityRole="button"
        accessibilityLabel={pickerAccessibilityLabel({ label, isRequired, value: value.text })}
        accessibilityHint={pickerAccessibilityHint(help)}
        accessibilityState={{ disabled: isDisabled }}
        disabled={isDisabled}
        onPress={() => setOpen(true)}
        {...focusProps}
        style={({ pressed }) => {
          const c = pickerTriggerColors(colors, { pressed, open, invalid, disabled: isDisabled });
          return [
            {
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing[100],
              minHeight: theme.minTouchTarget,
              paddingHorizontal: padding.horizontal,
              paddingVertical: padding.vertical,
              borderWidth: border,
              borderColor: c.border,
              borderRadius: theme.cornerRadius.medium,
              borderCurve: 'continuous',
              backgroundColor: c.background,
            },
            focusRingStyle(colors, focusVisible),
          ];
        }}
      >
        {({ pressed }) => {
          const { content } = pickerTriggerColors(colors, { pressed, open, invalid, disabled: isDisabled });
          return (
            <>
              {selected?.icon !== undefined ? (
                <View style={{ minWidth: lineHeight, height: lineHeight, alignItems: 'center', justifyContent: 'center' }}>
                  {selected.icon({ color: content, size: lineHeight })}
                </View>
              ) : null}
              <Text variant="ui" style={{ flex: 1, color: content }}>
                {value.text}
              </Text>
              {showErrorIcon ? <Glyph name="alert" color={colors.negativeVisual} size={lineHeight} /> : null}
              {/* S2 turns its chevron to point down. */}
              <View style={{ transform: [{ rotate: '90deg' }] }}>
                <Glyph name="chevronRight" color={content} />
              </View>
            </>
          );
        }}
      </Pressable>
      <FieldHelpText help={help} disabled={isDisabled} hidden />
      <ActionSheet
        visible={open}
        title={label}
        actions={pickerActions(items, selectedKey, onSelectionChange)}
        onClose={() => setOpen(false)}
        onDismiss={() => setDismissals((count) => count + 1)}
        bottomInset={bottomInset}
      />
    </View>
  );
}
