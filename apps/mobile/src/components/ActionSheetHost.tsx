// One action sheet (a tray) for the whole app: screens and rows ask for it with useActionSheet()
// instead of each mounting their own modal. Trays replace popovers and menus on mobile.

import { ActionSheet, type ActionSheetAction } from '@beacon/ui-native';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export interface ActionSheetOptions {
  /** What the actions apply to, e.g. "Post by Ada Lovelace". */
  readonly title?: string;
  readonly message?: string;
  readonly actions: readonly ActionSheetAction[];
}

const ShowActionSheet = createContext<(options: ActionSheetOptions) => void>(() => undefined);

export function ActionSheetHost({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  // The options stay while the tray slides away, so its content doesn't vanish mid-animation.
  const [options, setOptions] = useState<ActionSheetOptions | null>(null);
  const [visible, setVisible] = useState(false);
  const show = useCallback((next: ActionSheetOptions) => {
    setOptions(next);
    setVisible(true);
  }, []);
  const close = useCallback(() => setVisible(false), []);
  const value = useMemo(() => show, [show]);
  return (
    <ShowActionSheet.Provider value={value}>
      {children}
      <ActionSheet
        visible={visible && options !== null}
        title={options?.title}
        message={options?.message}
        actions={options?.actions ?? []}
        onClose={close}
        bottomInset={insets.bottom}
      />
    </ShowActionSheet.Provider>
  );
}

/** Opens the app's action sheet with these actions; each runs after the tray has closed. */
export function useActionSheet(): (options: ActionSheetOptions) => void {
  return useContext(ShowActionSheet);
}
