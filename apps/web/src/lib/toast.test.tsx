import {ApiError} from '@beacon/api';
import {Provider, ToastContainer} from '@react-spectrum/s2';
import {act, render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {ApiProblemError} from './http';
import {closeAllToasts, toast, tryAgain} from './toast';

function renderToasts() {
  return render(
    <Provider locale="en-GB">
      <ToastContainer placement="bottom" />
    </Provider>
  );
}

/** The toast showing `message`: S2 renders each as an alertdialog in the toast region. */
const toastWith = (message: string) =>
  screen.getByText(message).closest<HTMLElement>('[role="alertdialog"]')!;

describe('toast', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows a message with only a close button when there is no action', () => {
    renderToasts();

    act(() => toast('negative', 'The post wasn’t pinned.'));

    const buttons = within(toastWith('The post wasn’t pinned.')).getAllByRole('button');
    expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual(['Dismiss']);
  });

  it('closes a confirmation after 5 seconds, but keeps an error until it is dismissed', () => {
    vi.useFakeTimers();
    renderToasts();

    act(() => toast('positive', 'Post pinned.'));
    expect(screen.getByText('Post pinned.')).toBeDefined();
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.queryByText('Post pinned.')).toBeNull();

    act(() => toast('negative', 'The post wasn’t deleted.'));
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByText('The post wasn’t deleted.')).toBeDefined();
  });

  it('offers one action, which runs and closes the toast', async () => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    renderToasts();

    act(() => toast('negative', 'The post wasn’t pinned.', {actionLabel: 'Try again', onAction}));
    await user.click(
      within(toastWith('The post wasn’t pinned.')).getByRole('button', {name: 'Try again'})
    );

    expect(onAction).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('The post wasn’t pinned.')).toBeNull();
  });

  it('keeps the toast after its action when asked to', async () => {
    const user = userEvent.setup();
    renderToasts();

    act(() =>
      toast('neutral', 'Link copied', {
        actionLabel: 'Copy again',
        onAction: () => {},
        shouldCloseOnAction: false
      })
    );
    await user.click(screen.getByRole('button', {name: 'Copy again'}));

    expect(screen.getByText('Link copied')).toBeDefined();
  });

  it('never times out a toast with an action, even a confirmation', () => {
    vi.useFakeTimers();
    renderToasts();

    act(() => toast('positive', 'Post deleted', {actionLabel: 'Undo', onAction: () => {}}));
    act(() => vi.advanceTimersByTime(60_000));

    expect(within(toastWith('Post deleted')).getByRole('button', {name: 'Undo'})).toBeDefined();
  });

  it('closes every toast, with or without an action, for the next test', () => {
    renderToasts();
    act(() => {
      toast('negative', 'The poll wasn’t closed.', {actionLabel: 'Try again', onAction: () => {}});
      toast('info', 'Saved for later.');
    });
    expect(screen.getByText('Saved for later.')).toBeDefined();

    act(() => closeAllToasts());

    // The toast region goes when its last toast does.
    expect(screen.queryByRole('region')).toBeNull();
  });
});

describe('tryAgain', () => {
  const retry = () => {};

  it('offers "Try again" when Beacon couldn’t be reached or failed itself', () => {
    expect(tryAgain(new TypeError('Failed to fetch'), retry)).toEqual({
      actionLabel: 'Try again',
      onAction: retry
    });
    expect(tryAgain(new ApiProblemError(503), retry)?.actionLabel).toBe('Try again');
    expect(tryAgain(new ApiError(500), retry)?.actionLabel).toBe('Try again');
  });

  it('offers nothing when the server refused: asking again gets the same answer', () => {
    expect(tryAgain(new ApiProblemError(403), retry)).toBeUndefined();
    expect(tryAgain(new ApiProblemError(409), retry)).toBeUndefined();
    expect(tryAgain(new ApiProblemError(429), retry)).toBeUndefined();
  });
});
