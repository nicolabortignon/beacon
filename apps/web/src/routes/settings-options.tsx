import type {SessionResponse, User} from '@beacon/core';
import {Radio, RadioGroup} from '@react-spectrum/s2';
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {PageLayout} from '../app/PageLayout';
import {sessionQueryKey} from '../lib/session';
import {
  getThemeChoice,
  parseThemeChoice,
  saveThemeChoice,
  setThemeChoice,
  type ThemeChoice,
  useThemeChoice
} from '../lib/themePreference';
import {toast} from '../lib/toast';

interface ThemeChange {
  theme: ThemeChoice;
  previous: ThemeChoice;
}

/** How Beacon looks and works for you, on every device you sign in on. */
export function OptionsSettingsPage() {
  return (
    <PageLayout title="Options" description="How Beacon looks for you, on all your devices.">
      <ThemeSetting />
    </PageLayout>
  );
}

function ThemeSetting() {
  const queryClient = useQueryClient();
  const choice = useThemeChoice();
  const save = useMutation<User, Error, ThemeChange>({
    mutationFn: ({theme}) => saveThemeChoice(theme),
    // One at a time, in order, so the last choice is the one the account keeps.
    scope: {id: 'theme'},
    onSuccess: user =>
      queryClient.setQueryData<SessionResponse>(
        sessionQueryKey,
        session => session && {...session, user}
      ),
    onError: (_error, {theme, previous}) => {
      // Unless another choice has been made since, back to what was there before.
      if (getThemeChoice() === theme) setThemeChoice(previous);
      toast('negative', 'Your theme wasn’t saved. Try again.');
    }
  });

  function choose(value: string) {
    const theme = parseThemeChoice(value);
    if (theme === choice) return;
    // Applied at once; the account catches up.
    setThemeChoice(theme);
    save.mutate({theme, previous: choice});
  }

  return (
    <RadioGroup
      label="Theme"
      name="theme"
      value={choice}
      onChange={choose}
      description="System follows your device’s setting.">
      <Radio value="system">System</Radio>
      <Radio value="light">Light</Radio>
      <Radio value="dark">Dark</Radio>
    </RadioGroup>
  );
}
