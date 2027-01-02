import { Button, InlineAlert, Text, TextField, useShowToast, useTheme, type TextFieldProps } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { View, type ScrollView, type TextInput } from 'react-native';
import { StackScroll } from '@/components/Screen';
import { changePassword } from '@/lib/accountsApi';
import type { ErrorMessage } from '@/lib/messages';
import {
  PASSWORD_FIELDS,
  PASSWORD_RULES,
  passwordChangedMessage,
  submitPasswordChange,
  type PasswordField,
  type PasswordValues,
} from '@/lib/passwordChange';
import { useApi, useSession } from '@/lib/session';
import { firstInvalidField, type FieldErrors } from '@/lib/validation';

const EMPTY: PasswordValues = { currentPassword: '', newPassword: '', confirmPassword: '' };

/** Change password (`POST /me/password`, the web app's Settings › Security). Pushed from Signed-in devices. */
export default function ChangePasswordScreen() {
  const api = useApi();
  const { replaceToken } = useSession();
  const router = useRouter();
  const { spacing } = useTheme();
  const showToast = useShowToast();
  const [values, setValues] = useState<PasswordValues>(EMPTY);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<PasswordField>>({});
  const [alert, setAlert] = useState<ErrorMessage | null>(null);
  const [attempts, setAttempts] = useState(0);
  const [pending, setPending] = useState(false);
  // After a refusal the first invalid field is focused, and scrolled into view above the keyboard,
  // once the errors have rendered.
  const [reveal, setReveal] = useState<{ readonly field: PasswordField; readonly attempt: number } | null>(null);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const inputs = useRef<Partial<Record<PasswordField, ComponentRef<typeof TextInput> | null>>>({});
  // A change still goes through after the person has gone back (the token must be replaced), but
  // then there's no screen left to leave.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (reveal === null) return;
    const input = inputs.current[reveal.field];
    if (input === null || input === undefined) return;
    input.focus();
    const scroll = scrollRef.current;
    const content = scroll?.getInnerViewRef();
    if (scroll === null || content === null || content === undefined) return;
    // Leaves room above the input for its label.
    input.measureLayout(content, (_x, y) => scroll.scrollTo({ y: Math.max(0, y - spacing[700]), animated: true }), () => undefined);
  }, [reveal, spacing]);

  const submit = async () => {
    if (pending) return;
    setPending(true);
    setAlert(null);
    const outcome = await submitPasswordChange(values, { change: (passwords) => changePassword(api, passwords), replaceToken });
    setPending(false);
    switch (outcome.kind) {
      case 'cancelled':
        return;
      case 'changed':
        // The session already carries on with its new token.
        setValues(EMPTY);
        showToast('positive', passwordChangedMessage(outcome.sessionsEnded));
        if (mounted.current) router.back();
        return;
      case 'failed': {
        setAttempts((count) => count + 1);
        setFieldErrors(outcome.fieldErrors);
        setAlert(outcome.alert);
        const first = firstInvalidField(outcome.fieldErrors, PASSWORD_FIELDS);
        if (first !== null) setReveal((previous) => ({ field: first, attempt: (previous?.attempt ?? 0) + 1 }));
        return;
      }
    }
  };

  // What the three secure fields share; `next` moves to the following one, the last one sends.
  const field = (name: PasswordField, next: (() => void) | null): Partial<TextFieldProps> => ({
    ref: (input: ComponentRef<typeof TextInput> | null) => {
      inputs.current[name] = input;
    },
    value: values[name],
    onChangeText: (text: string) => {
      setValues((current) => ({ ...current, [name]: text }));
      setFieldErrors(({ [name]: _cleared, ...rest }) => rest);
    },
    errorMessage: fieldErrors[name],
    secureTextEntry: true,
    autoCapitalize: 'none',
    autoCorrect: false,
    returnKeyType: next === null ? 'go' : 'next',
    submitBehavior: next === null ? 'blurAndSubmit' : 'submit',
    onSubmitEditing: next ?? submit,
  });

  return (
    <StackScroll scrollRef={scrollRef}>
      <Text tone="subdued">Changing your password signs you out on your other devices. This one stays signed in.</Text>
      <View style={{ gap: spacing[400] }}>
        <TextField
          label="Current password"
          autoComplete="current-password"
          textContentType="password"
          {...field('currentPassword', () => inputs.current.newPassword?.focus())}
        />
        <TextField
          label="New password"
          description={PASSWORD_RULES}
          autoComplete="new-password"
          textContentType="newPassword"
          {...field('newPassword', () => inputs.current.confirmPassword?.focus())}
        />
        <TextField label="Confirm new password" autoComplete="new-password" textContentType="newPassword" {...field('confirmPassword', null)} />
      </View>
      {/* Next to the button, where the person is when it appears; each attempt reads it out again. */}
      {alert !== null ? (
        <InlineAlert variant="negative" title={alert.title} announceKey={attempts}>
          {alert.detail}
        </InlineAlert>
      ) : null}
      <Button variant="accent" isPending={pending} onPress={submit}>
        Change password
      </Button>
    </StackScroll>
  );
}
