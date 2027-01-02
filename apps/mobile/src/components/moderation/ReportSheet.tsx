// The report sheet (Eltanin): why someone is reporting a post or a comment, and details for the
// moderators, then Report or Cancel. One sheet for the whole app, as with the action sheet: screens
// and rows open it with useReportSheet(), usually from a post's or a comment's action sheet. The
// rules and words are in lib/reports.ts.
//
// Kit pieces only, no custom component: S2's Dialog becomes the kit's Tray on mobile, with the kit's
// RadioGroup (S2 RadioGroup), multiline TextField (S2 TextArea), InlineAlert and Buttons (S2
// ButtonGroup: Cancel, then the accent Report).
//
// Presented in a Tray over the current screen, not as a modal route: on iOS a toast can't show over
// a native modal screen, and a report ends with a toast. The Tray is itself a modal while it's up,
// so errors stay in the sheet, in an InlineAlert, and the toast waits until the tray has gone (its
// onDismiss), as the Tray asks.
//
// The keyboard: Cancel and Report stay docked under the fields, and on iOS the sheet rises by the
// keyboard's height (Android resizes the window for it); the fields scroll so the note, the last of
// them, stays in view while it's being written.
//
// Screen readers: the title takes focus once the sheet is up, so it's read first; the reasons are a
// radio group; errors are read out as they appear (the kit's fields and InlineAlert do it).

import { REPORT_REASON_OPTIONS, type ReportReason, type ReportTarget } from '@beacon/core';
import { Button, InlineAlert, RadioGroup, Text, TextField, Tray, useShowToast, useTheme } from '@beacon/ui-native';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { AccessibilityInfo, Keyboard, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  REPORT_COPY,
  checkReport,
  noteDescription,
  reportFailure,
  reportSentToast,
  reportSheetTitle,
  useReport,
  type ReportProblems,
  type ReportSent,
} from '@/lib/reports';
import { useSession } from '@/lib/session';
import { useKeyboardHeight } from '@/lib/useKeyboardVisible';

const OpenReportSheet = createContext<(target: ReportTarget) => void>(() => undefined);

/** Opens the report sheet about `target`. Call it once the action sheet it came from has closed. */
export function useReportSheet(): (target: ReportTarget) => void {
  return useContext(OpenReportSheet);
}

/** Hosts the app's report sheet, under the toasts (the outcome is one) and over every screen. */
export function ReportSheetHost({ children }: { children: ReactNode }) {
  const { signedIn } = useSession();
  const showToast = useShowToast();
  // Each opening mounts a fresh sheet; it stays while the tray slides away.
  const [opened, setOpened] = useState<{ readonly target: ReportTarget; readonly key: number } | null>(null);
  const [visible, setVisible] = useState(false);
  // A report that went through, waiting for the tray to go before its toast shows.
  const sent = useRef<ReportSent | null>(null);

  const open = useCallback((target: ReportTarget) => {
    // A keyboard left up by the screen below would cover the tray: it only makes room for one it saw open.
    Keyboard.dismiss();
    sent.current = null;
    setOpened((current) => ({ target, key: (current?.key ?? 0) + 1 }));
    setVisible(true);
  }, []);
  const close = useCallback(() => setVisible(false), []);
  const onSent = useCallback((outcome: ReportSent) => {
    sent.current = outcome;
    setVisible(false);
  }, []);
  const dismissed = useCallback(() => {
    const outcome = sent.current;
    sent.current = null;
    setOpened(null);
    if (outcome === null) return;
    const toast = reportSentToast(outcome);
    showToast(toast.variant, toast.message);
  }, [showToast]);

  // Signing out, or the session ending any other way, closes it: nothing stays open for the next person.
  useEffect(() => {
    if (!signedIn) setVisible(false);
  }, [signedIn]);

  return (
    <OpenReportSheet.Provider value={open}>
      {children}
      {opened !== null ? <ReportSheet key={opened.key} target={opened.target} visible={visible} onClose={close} onSent={onSent} onDismiss={dismissed} /> : null}
    </OpenReportSheet.Provider>
  );
}

/** Long enough for the tray to have slid in (the kit's enter motion is 250ms) before focus moves. */
const FOCUS_AFTER_OPEN_MS = 400;

interface ReportSheetProps {
  target: ReportTarget;
  visible: boolean;
  /** Cancel, the scrim, Back or the escape gesture: set `visible` to false. */
  onClose: () => void;
  /** The report went through (new, or already made): close, and say so once the tray has gone. */
  onSent: (sent: ReportSent) => void;
  /** The tray has gone. */
  onDismiss: () => void;
}

function ReportSheet({ target, visible, onClose, onSent, onDismiss }: ReportSheetProps) {
  const { spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardHeight();
  const { send, sending } = useReport(target);
  const title = reportSheetTitle(target.kind);

  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState('');
  // Errors show once Report has been pressed, then follow the fields as they change (playbook §4.1).
  const [submitted, setSubmitted] = useState(false);
  // What the server refused, field by field, until that field changes.
  const [refused, setRefused] = useState<ReportProblems | null>(null);
  const [alert, setAlert] = useState<{ readonly title: string; readonly detail: string; readonly attempt: number } | null>(null);
  const attempts = useRef(0);

  const check = checkReport({ reason, note });
  const reasonError = (submitted && !check.ok ? check.reasonError : null) ?? refused?.reasonError ?? null;
  // A note the server would refuse says so at once, as the person writes it.
  const noteError = (!check.ok ? check.noteError : null) ?? refused?.noteError ?? null;

  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const noteY = useRef(0);
  const noteFocused = useRef(false);
  const keepNoteInView = useCallback(() => {
    if (noteFocused.current) scroll.current?.scrollToEnd({ animated: true });
  }, []);
  useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', keepNoteInView);
    return () => shown.remove();
  }, [keepNoteInView]);

  const heading = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(() => {
      if (heading.current !== null) AccessibilityInfo.sendAccessibilityEvent(heading.current, 'focus');
    }, FOCUS_AFTER_OPEN_MS);
    return () => clearTimeout(timer);
  }, [visible]);

  const submit = async () => {
    setSubmitted(true);
    setAlert(null);
    if (!check.ok) {
      // The first field to fix: the reasons are at the top.
      scroll.current?.scrollTo({ y: check.reasonError !== null ? 0 : noteY.current, animated: true });
      return;
    }
    Keyboard.dismiss();
    const result = await send(check.request);
    if (result.ok) {
      onSent(result.data);
      return;
    }
    // Nothing to say when the sheet was closed meanwhile, or the session ended (sign-in is showing).
    const failure = reportFailure(result.error);
    if (failure === null) return;
    setRefused(failure.alert === null ? failure : null);
    if (failure.alert !== null) setAlert({ ...failure.alert, attempt: ++attempts.current });
    scroll.current?.scrollTo({ y: 0, animated: true });
  };

  return (
    <Tray
      visible={visible}
      onClose={onClose}
      onDismiss={onDismiss}
      accessibilityLabel={title}
      // Above the keyboard there's no home indicator to clear.
      bottomInset={keyboardHeight > 0 ? 0 : insets.bottom}
      scrollable={false}
    >
      <View ref={heading} accessible accessibilityRole="header" style={{ paddingHorizontal: spacing[400], paddingTop: spacing[200], paddingBottom: spacing[100] }}>
        <Text variant="titleSm">{title}</Text>
      </View>
      <ScrollView
        ref={scroll}
        style={{ flexGrow: 0, flexShrink: 1 }}
        contentContainerStyle={{ paddingHorizontal: spacing[400], paddingVertical: spacing[200], gap: spacing[400] }}
        alwaysBounceVertical={false}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={keepNoteInView}
      >
        <Text variant="bodySm">{REPORT_COPY.intro}</Text>
        {alert !== null ? (
          <InlineAlert variant="negative" title={alert.title} announceKey={alert.attempt}>
            {alert.detail}
          </InlineAlert>
        ) : null}
        <RadioGroup
          label={REPORT_COPY.reasonLabel}
          options={REPORT_REASON_OPTIONS}
          value={reason}
          onChange={(value) => {
            setReason(value);
            setRefused(null);
          }}
          errorMessage={reasonError ?? undefined}
        />
        <View onLayout={(event) => (noteY.current = event.nativeEvent.layout.y)}>
          <TextField
            label={REPORT_COPY.noteLabel}
            description={noteDescription(note)}
            errorMessage={noteError ?? undefined}
            value={note}
            onChangeText={(value) => {
              setNote(value);
              setRefused(null);
            }}
            onFocus={() => {
              noteFocused.current = true;
            }}
            onBlur={() => {
              noteFocused.current = false;
            }}
            multiline
            autoCapitalize="sentences"
          />
        </View>
      </ScrollView>
      <View style={{ flexDirection: 'row', gap: spacing[200], paddingHorizontal: spacing[400], paddingTop: spacing[200] }}>
        <Button variant="secondary" onPress={onClose} style={{ flex: 1 }}>
          {REPORT_COPY.cancel}
        </Button>
        <Button variant="accent" isPending={sending} onPress={submit} style={{ flex: 1 }}>
          {REPORT_COPY.send}
        </Button>
      </View>
      {/* iOS: the keyboard covers the bottom of the screen, where the tray sits; this lifts the rest above it. */}
      {keyboardHeight > 0 ? <View style={{ height: keyboardHeight }} /> : null}
    </Tray>
  );
}
