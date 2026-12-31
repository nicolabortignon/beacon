import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { MAX_CONTENT_WIDTH } from './layout';
import { useTheme } from './theme';
import { scrimColor } from './trayModel';

export interface TrayProps {
  visible: boolean;
  /**
   * Called when the person asks to close the tray: the scrim, Android Back or the VoiceOver escape
   * gesture. Set `visible` to false here.
   */
  onClose: () => void;
  /**
   * Called once the tray has closed and its modal has gone. Show an alert or navigate from here: on
   * iOS, an alert presented while a modal is still being dismissed never appears.
   */
  onDismiss?: () => void;
  /** Names the tray for screen readers, e.g. "Post options". */
  accessibilityLabel?: string;
  /** Bottom safe-area inset from the app (ui-native doesn't depend on react-native-safe-area-context). */
  bottomInset?: number;
  /** Runs edge to edge, so pad it yourself; it scrolls when it's taller than the tray. */
  children: ReactNode;
  /**
   * False when the content scrolls itself, such as a long FlatList, which mustn't sit inside a
   * ScrollView. Give it `flexShrink: 1` so it fits the tray (at most 90% of the screen).
   */
  scrollable?: boolean;
}

// Spectrum 2 motion: enter with ease-out, leave sooner with ease-in; the sheet and scrim share one curve.
const ENTER = { duration: 250, easing: Easing.bezier(0, 0, 0.4, 1) };
const EXIT = { duration: 190, easing: Easing.bezier(0.5, 0, 1, 1) };
const IOS = Platform.OS === 'ios';
/** iOS reports the end of a dismissal through Modal's onDismiss; if that never comes, carry on after this. */
const IOS_DISMISS_FALLBACK_MS = 500;
// Without these, an iPad in landscape would be turned to portrait while the tray is open.
const ORIENTATIONS = ['portrait', 'portrait-upside-down', 'landscape'] as const;

/** Whether the person has asked for less motion (Reduce Motion on iOS, Remove animations on Android). */
function useReduceMotion(): boolean {
  const [reduceMotion, setReduceMotion] = useState(false);
  useEffect(() => {
    let current = true;
    AccessibilityInfo.isReduceMotionEnabled().then(
      (enabled) => {
        if (current) setReduceMotion(enabled);
      },
      // If the setting can't be read, keep the motion.
      () => undefined,
    );
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => {
      current = false;
      subscription.remove();
    };
  }, []);
  return reduceMotion;
}

/**
 * A bottom sheet over a dimmed scrim: the mobile replacement for popovers and menus. The sheet slides
 * up (it fades with Reduce Motion), is as tall as its content up to 90% of the screen and then
 * scrolls, and keeps to a readable width on tablets. Screen readers stay inside it; the scrim, Back
 * and the VoiceOver escape gesture call `onClose`.
 */
export function Tray({ visible, onClose, onDismiss, accessibilityLabel, bottomInset = 0, children, scrollable = true }: TrayProps) {
  const theme = useTheme();
  const { colors, spacing } = theme;
  const { height: windowHeight } = useWindowDimensions();
  const reduceMotion = useReduceMotion();
  // 0 is closed (the sheet below the screen, the scrim clear) and 1 is open.
  const [progress] = useState(() => new Animated.Value(0));
  // The modal is up from opening until the sheet has finished leaving.
  const [presented, setPresented] = useState(false);
  // Each opening mounts a fresh sheet and measures it, so it slides by exactly its own height.
  const [opening, setOpening] = useState(0);
  const [sheetHeight, setSheetHeight] = useState(0);
  const measured = sheetHeight > 0;

  const onDismissRef = useRef(onDismiss);
  useEffect(() => {
    onDismissRef.current = onDismiss;
  });
  // True from when the modal is taken down until onDismiss has been called, so it's called once.
  const awaitingDismiss = useRef(false);
  const finishDismiss = useCallback(() => {
    if (!awaitingDismiss.current) return;
    awaitingDismiss.current = false;
    onDismissRef.current?.();
  }, []);

  // Open: put the modal up with a fresh sheet, which slides in once it has been measured.
  useEffect(() => {
    if (!visible || presented) return;
    awaitingDismiss.current = false;
    setSheetHeight(0);
    setOpening((count) => count + 1);
    setPresented(true);
  }, [visible, presented]);

  // Slide in, from wherever the sheet is if it's reopened while leaving.
  useEffect(() => {
    if (!visible || !presented || !measured) return;
    const animation = Animated.timing(progress, { toValue: 1, ...ENTER, useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [visible, presented, measured, progress]);

  // Close: slide out, then take the modal down. Reopening stops this, and the modal stays up.
  useEffect(() => {
    if (visible || !presented) return;
    const animation = Animated.timing(progress, { toValue: 0, ...EXIT, useNativeDriver: true });
    animation.start(({ finished }) => {
      if (!finished) return;
      awaitingDismiss.current = true;
      setPresented(false);
    });
    return () => animation.stop();
  }, [visible, presented, progress]);

  // Once the modal is down, say so. iOS reports the end of its dismissal through Modal's onDismiss,
  // with a timer as a safety net; elsewhere the modal goes with the commit that hid it, so the next
  // tick is late enough.
  useEffect(() => {
    if (presented || !awaitingDismiss.current) return;
    const timer = setTimeout(finishDismiss, IOS ? IOS_DISMISS_FALLBACK_MS : 0);
    return () => clearTimeout(timer);
  }, [presented, finishDismiss]);

  // Until the sheet is measured, the window height is enough to keep it out of sight.
  const offset = measured ? sheetHeight : windowHeight;
  // With Reduce Motion the sheet stays in place and fades with the scrim.
  const translateY = useMemo(
    () => (reduceMotion ? 0 : progress.interpolate({ inputRange: [0, 1], outputRange: [offset, 0] })),
    [progress, offset, reduceMotion],
  );

  return (
    <Modal
      visible={presented}
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={ORIENTATIONS}
      onRequestClose={onClose}
      onDismiss={finishDismiss}
    >
      {/* Nothing takes touches while the sheet is leaving. */}
      <View style={[styles.fill, { justifyContent: 'flex-end', pointerEvents: visible ? 'box-none' : 'none' }]}>
        {/* Pressing the scrim closes the tray. Screen readers and keyboards skip it: they have the
            sheet's own controls, Back and the escape gesture. */}
        <Pressable
          accessible={false}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          focusable={false}
          onPress={onClose}
          style={StyleSheet.absoluteFill}
        >
          <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: scrimColor(theme.colorScheme), opacity: progress }]} />
        </Pressable>
        <Animated.View
          key={opening}
          accessibilityViewIsModal
          accessibilityLabel={accessibilityLabel}
          onAccessibilityEscape={onClose}
          onLayout={(event) => setSheetHeight(event.nativeEvent.layout.height)}
          style={[
            styles.sheet,
            {
              backgroundColor: colors.backgroundElevated,
              borderTopLeftRadius: theme.cornerRadius.extraLarge,
              borderTopRightRadius: theme.cornerRadius.extraLarge,
              opacity: reduceMotion ? progress : 1,
              transform: [{ translateY }],
            },
          ]}
        >
          {scrollable ? (
            <ScrollView
              style={styles.scroll}
              contentContainerStyle={{ paddingTop: spacing[200], paddingBottom: bottomInset + spacing[300] }}
              alwaysBounceVertical={false}
              keyboardShouldPersistTaps="handled"
            >
              {children}
            </ScrollView>
          ) : (
            <View style={[styles.scroll, { flexShrink: 1, paddingTop: spacing[200], paddingBottom: bottomInset + spacing[300] }]}>{children}</View>
          )}
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  sheet: {
    width: '100%',
    maxWidth: MAX_CONTENT_WIDTH,
    maxHeight: '90%',
    alignSelf: 'center',
    borderCurve: 'continuous',
    // Clips pressed rows to the rounded corners.
    overflow: 'hidden',
  },
  // Sizes the scroll view to its content, up to the sheet's maximum height.
  scroll: { flexGrow: 0 },
});
