// Stand-ins for React Native and the kit in component tests (jsdom). Each view draws a DOM element
// that keeps what a test looks at: its text, its accessibility role, name and hint (as `data-role`,
// `aria-label` and `data-hint`), and a press (as a click). Styles are dropped. Only tests import
// this file, so none of it ships.
//
//   vi.mock('react-native', async () => (await import('../test/nativeStubs')).reactNative);
//   vi.mock('@beacon/ui-native', async () => (await import('../test/nativeStubs')).uiNative);

import { createElement, type ReactNode, type Ref } from 'react';

interface StubProps {
  readonly children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
  readonly accessibilityRole?: string;
  readonly accessibilityLabel?: string;
  readonly accessibilityHint?: string;
  readonly onPress?: () => void;
  /** Passed on to the DOM element, so a test can see which element a ref was given. */
  readonly ref?: Ref<HTMLElement>;
}

/** A view named `name` in the DOM (`data-native`), drawn as `tag`. */
function stub(name: string, tag: 'div' | 'span' = 'div') {
  function Stub({ children, accessibilityRole, accessibilityLabel, accessibilityHint, onPress, ref }: StubProps) {
    return createElement(
      tag,
      { 'data-native': name, 'data-role': accessibilityRole, 'aria-label': accessibilityLabel, 'data-hint': accessibilityHint, onClick: onPress, ref },
      typeof children === 'function' ? children({ pressed: false }) : children,
    );
  }
  Stub.displayName = name;
  return Stub;
}

/**
 * A theme where every token is itself, and counts as 0 in arithmetic: components can read any
 * token, and the stand-ins ignore the styles they make.
 */
export const stubTheme: unknown = new Proxy(() => undefined, {
  get: (_target, key) => (key === Symbol.toPrimitive ? () => 0 : stubTheme),
  apply: () => stubTheme,
});

const ignore = () => undefined;

export const reactNative = {
  View: stub('View'),
  Text: stub('Text', 'span'),
  ScrollView: stub('ScrollView'),
  Pressable: stub('Pressable'),
  PixelRatio: { get: () => 2 },
  useWindowDimensions: () => ({ width: 390, height: 844, scale: 2, fontScale: 1 }),
  AccessibilityInfo: { sendAccessibilityEvent: ignore, announceForAccessibility: ignore, announceForAccessibilityWithOptions: ignore },
  Alert: { alert: ignore },
  Linking: { openURL: async () => undefined },
};

/** The kit's icon-only button: named by `label`, like the real one. */
function ActionButton({ label, onPress, children }: { label: string; onPress?: () => void; children?: ReactNode }) {
  return createElement('div', { 'data-native': 'ActionButton', 'data-role': 'button', 'aria-label': label, onClick: onPress }, children);
}

export const uiNative = {
  Text: stub('Text', 'span'),
  ActionButton,
  Avatar: () => null,
  useTheme: () => stubTheme,
  useShowToast: () => ignore,
  MAX_CONTENT_WIDTH: 720,
};
