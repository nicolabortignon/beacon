// S2 gap: S2 1.9.0's Toast (`ToastQueue` and `ToastContainer`) is React DOM on React Aria's toast
// region, with no React Native counterpart, and the kit had no toast (audit N32). This mirrors it.
// - Composes: the kit's Text, Glyph, focus ring and motion; an outline pill and a close button drawn
//   here in S2's static white, because the kit's Button has no `staticColor` yet (audit N14).
// - Tokens: neutral-subdued, informative, positive and negative backgrounds with white content (about
//   4.5:1 or more in both themes); transparent white 100/300/400 for the action; corner-radius-large;
//   the elevated shadow; 16px from the edges and whatever is docked at the bottom.
// - Behaviour: one toast at a time, newest first, bottom centre, above the tab bar, the keyboard (iOS)
//   and the safe areas. Confirmations close after 5 seconds (longer if Android's "Time to take action"
//   asks); errors and toasts with an action stay until dismissed. Touching a toast or leaving the app
//   pauses its count. Enters with a short rise and fade (ease-out), leaves with a fade (ease-in); with
//   Reduce Motion it only fades. Screen readers hear each toast once as it appears, through
//   AccessibilityInfo's queued announcement (iOS has no live regions in React Native, and Android's
//   would read it again whenever it re-rendered); the message, the action and "Dismiss" can be
//   reached by swiping to the end of the screen. Nothing moves focus.
// - Modal screens: iOS draws a screen presented as a modal over the app's root view, toasts included,
//   so such a screen wraps its content in `ScreenToastRegion`. While it's on show its region draws the
//   toasts and the root one stands down (`ToastRegions`): one region at a time, handing a toast over
//   without its exit, so it's never on screen in two places and is announced once, by whichever region
//   shows it first. Its action stays at the end of the screen on top. Android draws modal screens
//   under the root region, so they need none.
// - Exit: S2 for React Native, or a Button with `staticColor` for the action and close button.

import type { ColorPalette } from '@beacon/tokens';
import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, AppState, Keyboard, Platform, Pressable, StyleSheet, View } from 'react-native';
import { pressInScale } from './buttonStyle';
import { focusRingStyle, useFocusRing } from './focusRing';
import { Glyph } from './Glyph';
import { ENTER_MOTION, EXIT_MOTION, useReduceMotion } from './motion';
import { boxShadow } from './shadow';
import { Text } from './Text';
import { useTheme } from './theme';
import {
  TOAST_MAX_WIDTH,
  TOAST_TIMEOUT_MS,
  ToastQueue,
  ToastRegions,
  toastActionColors,
  toastBottomOffset,
  toastColors,
  toastControls,
  toastGlyph,
  type Toast,
  type ToastControls,
} from './toastModel';

/** Shows a toast and returns a function that closes it. */
export type ShowToast = ToastControls['showToast'];

interface ToastContextValue extends ToastControls {
  readonly queue: ToastQueue;
  readonly regions: ToastRegions;
  readonly setBottomInset: (id: symbol, height: number | null) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

/** Where toasts sit: clear of the safe areas and of whatever is docked at the bottom. Read by the regions. */
interface ToastPlacement {
  readonly safeAreaBottom: number;
  /** The tallest bar docked at the bottom (`useToastBottomInset`), including the safe area under it. */
  readonly dockedHeight: number;
  readonly left: number;
  readonly right: number;
}

const ToastPlacementContext = createContext<ToastPlacement>({ safeAreaBottom: 0, dockedHeight: 0, left: 0, right: 0 });

export interface ToastProviderProps {
  children: ReactNode;
  /** Safe-area insets from the app (ui-native doesn't depend on react-native-safe-area-context). */
  insets?: { readonly bottom?: number; readonly left?: number; readonly right?: number };
}

/**
 * The app's toasts: put it around the navigator, inside ThemeProvider, and call `useShowToast()` in
 * screens. Tab bars and other bars docked at the bottom keep toasts above them with
 * `useToastBottomInset`; screens iOS presents as modals wrap their content in `ScreenToastRegion`.
 */
export function ToastProvider({ children, insets }: ToastProviderProps) {
  const [queue] = useState(() => new ToastQueue());
  const [regions] = useState(() => new ToastRegions());
  const [docked, setDocked] = useState<ReadonlyMap<symbol, number>>(() => new Map());

  const value = useMemo<ToastContextValue>(
    () => ({
      queue,
      regions,
      ...toastControls(queue),
      setBottomInset: (id, height) =>
        setDocked((current) => {
          if (height === null ? !current.has(id) : current.get(id) === height) return current;
          const next = new Map(current);
          if (height === null) next.delete(id);
          else next.set(id, height);
          return next;
        }),
    }),
    [queue, regions],
  );

  // A toast's time doesn't run out while the app is in the background.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => (state === 'active' ? queue.resume('background') : queue.pause('background')));
    return () => subscription.remove();
  }, [queue]);

  // Android's "Time to take action" accessibility setting can ask for longer than 5 seconds.
  useEffect(() => {
    let current = true;
    AccessibilityInfo.getRecommendedTimeoutMillis(TOAST_TIMEOUT_MS).then(
      (ms) => {
        if (current) queue.setTimeoutMs(ms);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [queue]);

  const safeAreaBottom = insets?.bottom ?? 0;
  const left = insets?.left ?? 0;
  const right = insets?.right ?? 0;
  const placement = useMemo<ToastPlacement>(
    () => ({ safeAreaBottom, dockedHeight: Math.max(0, ...docked.values()), left, right }),
    [safeAreaBottom, docked, left, right],
  );
  return (
    <ToastContext.Provider value={value}>
      <ToastPlacementContext.Provider value={placement}>
        {children}
        <ToastRegion queue={queue} regions={regions} region={null} placement={placement} />
      </ToastPlacementContext.Provider>
    </ToastContext.Provider>
  );
}

export interface ScreenToastRegionProps {
  children: ReactNode;
  /** Whether the screen is the one on show (Expo Router's `useIsFocused()`): it draws the toasts only then. */
  active?: boolean;
}

/**
 * Toasts on a screen drawn over the app's root view, where the provider's region can't be seen: on
 * iOS, a screen presented as a modal (`presentationCoversToasts`). Wrap the screen's content in it.
 * While `active`, it draws the toasts, the same queue, above its content, and the root region stands
 * down; tab bars and bars docked with `useToastBottomInset` count as they do there.
 */
export function ScreenToastRegion({ children, active = true }: ScreenToastRegionProps) {
  const context = useContext(ToastContext);
  const placement = useContext(ToastPlacementContext);
  const [region] = useState(() => Symbol('screen-toast-region'));
  const regions = context?.regions;
  useEffect(() => {
    if (regions === undefined || !active) return;
    return regions.claim(region);
  }, [regions, region, active]);
  return (
    <View style={{ flex: 1 }}>
      {children}
      {context !== null ? <ToastRegion queue={context.queue} regions={context.regions} region={region} placement={placement} /> : null}
    </View>
  );
}

/** Shows a toast: `showToast('positive', 'Post deleted', { actionLabel: 'Undo', onAction })`. */
export function useShowToast(): ShowToast {
  const context = useContext(ToastContext);
  if (context === null) throw new Error('useShowToast needs a ToastProvider above it');
  return context.showToast;
}

/** Closes every toast, shown or waiting: call it when the person signs out, so none is left for the next. */
export function useClearToasts(): () => void {
  const context = useContext(ToastContext);
  if (context === null) throw new Error('useClearToasts needs a ToastProvider above it');
  return context.clearToasts;
}

/**
 * Keeps toasts above something docked at the bottom of the screen, such as a tab bar, while the
 * caller is mounted. Pass its height, including the safe area under it, or null while it isn't showing.
 */
export function useToastBottomInset(height: number | null): void {
  const context = useContext(ToastContext);
  const [id] = useState(() => Symbol('toast-bottom-inset'));
  const setBottomInset = context?.setBottomInset;
  useEffect(() => {
    if (setBottomInset === undefined || height === null) return;
    setBottomInset(id, height);
    return () => setBottomInset(id, null);
  }, [setBottomInset, id, height]);
}

/** The keyboard's height while it's up, on iOS. Android resizes the window for it instead. */
function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const show = Keyboard.addListener('keyboardWillShow', (event) => setHeight(event.endCoordinates.height));
    const hide = Keyboard.addListener('keyboardWillHide', () => setHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return height;
}

interface ToastRegionProps {
  queue: ToastQueue;
  regions: ToastRegions;
  /** This region's claim in `regions`, or null for the provider's root region. */
  region: symbol | null;
  placement: ToastPlacement;
}

function ToastRegion({ queue, regions, region, placement }: ToastRegionProps) {
  const theme = useTheme();
  const { spacing } = theme;
  const { safeAreaBottom, dockedHeight, left, right } = placement;
  const owner = useSyncExternalStore(regions.subscribe, regions.getOwner, regions.getOwner);
  const drawing = owner === region;
  const queued = useSyncExternalStore(queue.subscribe, queue.getVisible, queue.getVisible);
  // The toast this region should show: none while another region draws them.
  const visible = drawing ? queued : null;
  const reduceMotion = useReduceMotion();
  const keyboardHeight = useKeyboardHeight();
  // The toast drawn, which stays while it leaves after the queue has moved on.
  const [shown, setShown] = useState<Toast | null>(null);
  const [progress] = useState(() => new Animated.Value(0));

  // Rise in the toast on screen; when the queue moves on, fade the old one out, then show the next.
  useEffect(() => {
    if (shown === null) {
      if (visible !== null) setShown(visible);
      return;
    }
    if (!drawing) {
      // Another region has taken the toasts (a modal screen opened or closed over this one): let go of
      // this one at once, without the exit, so it's never on screen in two places.
      progress.setValue(0);
      setShown(null);
      return;
    }
    const entering = visible?.key === shown.key;
    const animation = Animated.timing(progress, { toValue: entering ? 1 : 0, ...(entering ? ENTER_MOTION : EXIT_MOTION), useNativeDriver: true });
    animation.start(({ finished }) => {
      if (finished && !entering) setShown(visible);
    });
    return () => animation.stop();
  }, [drawing, visible, shown, progress]);

  // Say it as it appears, once, after whatever is being read. A toast that goes mid-touch (its
  // action or Dismiss was pressed) mustn't leave the count paused.
  useEffect(() => {
    if (shown === null) return;
    const announcement = queue.takeAnnouncement(shown.key);
    if (announcement !== null) AccessibilityInfo.announceForAccessibilityWithOptions(announcement, { queue: true });
    return () => queue.resume('touch');
  }, [shown, queue]);

  const motion = useMemo(
    () =>
      reduceMotion
        ? { opacity: progress }
        : {
            opacity: progress,
            transform: [
              { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [spacing[200], 0] }) },
              { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1] }) },
            ],
          },
    [reduceMotion, progress, spacing],
  );

  if (shown === null || !drawing) return null;
  const bottom = toastBottomOffset({ safeAreaBottom, tabBarHeight: dockedHeight, keyboardHeight, gap: spacing[300] });
  return (
    <View
      style={[
        StyleSheet.absoluteFill,
        {
          justifyContent: 'flex-end',
          paddingBottom: bottom,
          paddingLeft: left + spacing[300],
          paddingRight: right + spacing[300],
          // Touches pass through everywhere but the toast.
          pointerEvents: 'box-none',
        },
      ]}
    >
      <Animated.View
        onTouchStart={() => queue.pause('touch')}
        onTouchEnd={() => queue.resume('touch')}
        onTouchCancel={() => queue.resume('touch')}
        style={[
          // Nothing can be pressed while the toast leaves.
          { width: '100%', maxWidth: TOAST_MAX_WIDTH, alignSelf: 'center', pointerEvents: visible?.key === shown.key ? 'auto' : 'none' },
          motion,
        ]}
      >
        <ToastView key={shown.key} toast={shown} onAction={() => queue.act(shown.key)} onClose={() => queue.close(shown.key)} />
      </Animated.View>
    </View>
  );
}

function ToastView({ toast, onAction, onClose }: { toast: Toast; onAction: () => void; onClose: () => void }) {
  const theme = useTheme();
  const { spacing } = theme;
  const { background, content } = toastColors(theme.colors, toast.variant);
  const glyph = toastGlyph(toast.variant);
  const lineHeight = theme.textStyle('ui').lineHeight;
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing[300],
        minHeight: 56,
        paddingStart: spacing[300],
        paddingEnd: spacing[100],
        paddingVertical: spacing[200],
        borderRadius: theme.cornerRadius.large,
        borderCurve: 'continuous',
        backgroundColor: background,
        boxShadow: boxShadow(theme.shadows.elevated),
      }}
    >
      {/* The message and the action share a line when they fit; otherwise the action goes under it, at the end. */}
      <View style={{ flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing[500], rowGap: spacing[100] }}>
        <View accessible accessibilityRole="alert" accessibilityLabel={toast.message} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing[100], flexShrink: 1 }}>
          {glyph !== null ? (
            <View style={{ height: lineHeight, justifyContent: 'center' }}>
              <Glyph name={glyph} color={content} size={20} />
            </View>
          ) : null}
          <Text variant="ui" style={{ flexShrink: 1, color: content }}>
            {toast.message}
          </Text>
        </View>
        {toast.actionLabel !== undefined ? <ToastAction label={toast.actionLabel} onPress={onAction} /> : null}
      </View>
      <DismissButton color={content} onPress={onClose} />
    </View>
  );
}

/** S2's toast action: a secondary outline button in static white. */
function ToastAction({ label, onPress }: { label: string; onPress: () => void }) {
  const theme = useTheme();
  const { focusVisible, focusProps } = useFocusRing();
  const height = theme.controlHeight.medium;
  const slop = Math.max(0, (theme.minTouchTarget - height) / 2);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={{ top: slop, bottom: slop }}
      {...focusProps}
      style={({ pressed }) => {
        const colors = toastActionColors(theme.colors, pressed);
        return [
          {
            marginStart: 'auto',
            minHeight: height,
            paddingHorizontal: height / 2,
            justifyContent: 'center',
            borderRadius: 9999,
            borderCurve: 'continuous',
            borderWidth: theme.borderWidth[200],
            borderColor: colors.border,
            backgroundColor: colors.background,
            transform: [{ scale: pressed ? pressInScale(null) : 1 }],
          },
          staticWhiteRing(theme.colors, focusVisible),
        ];
      }}
    >
      <Text variant="ui" style={[theme.textStyle('ui', 700), { color: theme.colors.staticWhite, textAlign: 'center' }]}>
        {label}
      </Text>
    </Pressable>
  );
}

/** S2's close button in static white, at the platform's touch target size. */
function DismissButton({ color, onPress }: { color: string; onPress: () => void }) {
  const theme = useTheme();
  const { focusVisible, focusProps } = useFocusRing();
  const size = theme.minTouchTarget;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Dismiss"
      onPress={onPress}
      {...focusProps}
      style={({ pressed }) => [
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: pressed ? theme.colors.transparentWhite300 : 'transparent',
        },
        staticWhiteRing(theme.colors, focusVisible),
      ]}
    >
      <Glyph name="clear" color={color} size={20} />
    </Pressable>
  );
}

/** S2's focus ring on a coloured surface is white (`transparent-overlay-1000`) rather than blue. */
function staticWhiteRing(colors: ColorPalette, visible: boolean) {
  const ring = focusRingStyle(colors, visible);
  return visible ? { ...ring, outlineColor: colors.staticWhite } : ring;
}
