import type {ReactionType} from '@beacon/core';
import {act, screen, waitFor, within} from '@testing-library/react';
import {useState} from 'react';
import {describe, expect, it, vi} from 'vitest';
import {renderComponent} from '../../test/renderComponent';
import {ChooseReactionButton, ReactionPicker} from './ReactionPicker';

const LABELS = ['Like', 'Love', 'Celebrate', 'Thanks', 'Insightful', 'Funny', 'Sad'];

function pickerButtons() {
  return within(screen.getByRole('toolbar', {name: 'Reactions'})).getAllByRole('button');
}

describe('ReactionPicker', () => {
  it('is a toolbar of the seven reactions, each named by its label, the current one pressed', () => {
    renderComponent(<ReactionPicker value="love" onChange={() => {}} />);

    const buttons = pickerButtons();
    expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual(LABELS);
    expect(buttons.map(button => button.textContent)).toEqual([
      '👍',
      '❤️',
      '🎉',
      '🙏',
      '💡',
      '😄',
      '😢'
    ]);
    expect(buttons.map(button => button.getAttribute('aria-pressed'))).toEqual([
      'false',
      'true',
      'false',
      'false',
      'false',
      'false',
      'false'
    ]);
  });

  it('chooses a reaction with the pointer, and removes the current one when it’s chosen again', async () => {
    const onChange = vi.fn();
    const {user} = renderComponent(<ReactionPicker value="love" onChange={onChange} />);

    await user.click(screen.getByRole('button', {name: 'Celebrate'}));
    await user.click(screen.getByRole('button', {name: 'Love'}));

    expect(onChange.mock.calls).toEqual([['celebrate'], [null]]);
  });

  it('moves with the arrow keys, Home and End, and chooses with Enter or Space', async () => {
    const onChange = vi.fn();
    const {user} = renderComponent(<ReactionPicker value={null} onChange={onChange} autoFocus />);

    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Like'})));
    await user.keyboard('{ArrowRight}{ArrowRight}');
    expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Celebrate'}));
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Love'}));
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Sad'}));
    await user.keyboard('{Home}');
    expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Like'}));

    await user.keyboard('{ArrowRight}{Enter}');
    await user.keyboard('{ArrowRight} ');
    expect(onChange.mock.calls).toEqual([['love'], ['celebrate']]);
  });

  it('starts on the current reaction', async () => {
    renderComponent(<ReactionPicker value="funny" onChange={() => {}} autoFocus />);

    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Funny'}))
    );
  });
});

/** The button with the picker, holding the reaction as a page would. */
function Chooser({initial = null, onChange}: {initial?: ReactionType | null; onChange?: (type: ReactionType | null) => void}) {
  const [value, setValue] = useState<ReactionType | null>(initial);
  return (
    <>
      <button type="button">Before</button>
      <ChooseReactionButton
        value={value}
        onChange={type => {
          setValue(type);
          onChange?.(type);
        }}
      />
      <output>{value ?? 'none'}</output>
    </>
  );
}

describe('ChooseReactionButton', () => {
  it('opens the picker as a dialog, focused on the first reaction, and closes with Escape', async () => {
    const {user} = renderComponent(<Chooser />);
    const trigger = screen.getByRole('button', {name: 'Choose reaction'});
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    await user.click(trigger);

    const dialog = await screen.findByRole('dialog', {name: 'Choose a reaction'});
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    await waitFor(() =>
      expect(document.activeElement).toBe(within(dialog).getByRole('button', {name: 'Like'}))
    );
    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('chooses from the keyboard, then closes and returns focus to the button', async () => {
    const onChange = vi.fn();
    const {user} = renderComponent(<Chooser initial="love" onChange={onChange} />);

    screen.getByRole('button', {name: 'Choose reaction'}).focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', {name: 'Choose a reaction'});
    await waitFor(() =>
      expect(document.activeElement).toBe(within(dialog).getByRole('button', {name: 'Love'}))
    );
    await user.keyboard('{ArrowRight}{Enter}');

    expect(onChange).toHaveBeenCalledWith('celebrate');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('status').textContent).toBe('celebrate');
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Choose reaction'}))
    );
  });

  it('opens on hover after half a second, without taking focus, and closes when the pointer leaves', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const {user} = renderComponent(<Chooser />, {});
      const trigger = screen.getByRole('button', {name: 'Choose reaction'});

      await user.hover(trigger);
      act(() => void vi.advanceTimersByTime(400));
      expect(screen.queryByRole('toolbar', {name: 'Reactions'})).toBeNull();
      act(() => void vi.advanceTimersByTime(150));
      const toolbar = await screen.findByRole('toolbar', {name: 'Reactions'});
      expect(toolbar.contains(document.activeElement)).toBe(false);

      // Moving onto the picker keeps it open.
      await user.unhover(trigger);
      await user.hover(toolbar);
      act(() => void vi.advanceTimersByTime(1000));
      expect(screen.getByRole('toolbar', {name: 'Reactions'})).toBe(toolbar);

      await user.unhover(toolbar);
      act(() => void vi.advanceTimersByTime(400));
      await waitFor(() => expect(screen.queryByRole('toolbar', {name: 'Reactions'})).toBeNull());
    } finally {
      vi.useRealTimers();
    }
  });

  it('doesn’t open when the pointer only passes over it', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const {user} = renderComponent(<Chooser />);
      const trigger = screen.getByRole('button', {name: 'Choose reaction'});

      await user.hover(trigger);
      act(() => void vi.advanceTimersByTime(200));
      await user.unhover(trigger);
      act(() => void vi.advanceTimersByTime(1000));

      expect(screen.queryByRole('toolbar', {name: 'Reactions'})).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes a picker opened by hover with Escape, wherever focus is', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const {user} = renderComponent(<Chooser />);

      screen.getByRole('button', {name: 'Before'}).focus();
      await user.hover(screen.getByRole('button', {name: 'Choose reaction'}));
      act(() => void vi.advanceTimersByTime(600));
      await screen.findByRole('toolbar', {name: 'Reactions'});
      await user.keyboard('{Escape}');

      await waitFor(() => expect(screen.queryByRole('toolbar', {name: 'Reactions'})).toBeNull());
      expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Before'}));
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the Escape that closes a hover picker from what has focus, such as an edit', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const cancelled = vi.fn();
      const {user} = renderComponent(
        <>
          <input
            aria-label="Edit comment"
            onKeyDown={event => {
              if (event.key === 'Escape') cancelled();
            }}
          />
          <Chooser />
        </>
      );

      screen.getByRole('textbox', {name: 'Edit comment'}).focus();
      await user.hover(screen.getByRole('button', {name: 'Choose reaction'}));
      act(() => void vi.advanceTimersByTime(600));
      await screen.findByRole('toolbar', {name: 'Reactions'});
      await user.keyboard('{Escape}');

      await waitFor(() => expect(screen.queryByRole('toolbar', {name: 'Reactions'})).toBeNull());
      expect(cancelled).not.toHaveBeenCalled();
      // With the picker closed, Escape reaches it again.
      await user.keyboard('{Escape}');
      expect(cancelled).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('chooses with the pointer from a picker opened by hover', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const onChange = vi.fn();
      const {user} = renderComponent(<Chooser onChange={onChange} />);

      await user.hover(screen.getByRole('button', {name: 'Choose reaction'}));
      act(() => void vi.advanceTimersByTime(600));
      const toolbar = await screen.findByRole('toolbar', {name: 'Reactions'});
      await user.click(within(toolbar).getByRole('button', {name: 'Thanks'}));

      expect(onChange).toHaveBeenCalledWith('thanks');
      await waitFor(() => expect(screen.queryByRole('toolbar', {name: 'Reactions'})).toBeNull());
    } finally {
      vi.useRealTimers();
    }
  });
});
