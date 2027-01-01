import {act, render} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {watchVisibility} from '../test/visibility';
import {useInView} from './useInView';

function Watched({
  onVisible,
  visibleFraction,
  visibleMs
}: {
  onVisible: () => void;
  visibleFraction?: number;
  visibleMs?: number;
}) {
  const ref = useInView(onVisible, {visibleFraction, visibleMs});
  return <div ref={ref} data-testid="watched" />;
}

describe('useInView', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('calls back as soon as any of the element comes into view, by default', () => {
    const visibility = watchVisibility();
    const onVisible = vi.fn();
    const {getByTestId} = render(<Watched onVisible={onVisible} />);

    act(() => visibility.show(getByTestId('watched'), 0.1));

    expect(onVisible).toHaveBeenCalledTimes(1);
  });

  it('waits until enough of the element has been on screen for long enough', () => {
    const visibility = watchVisibility();
    const onVisible = vi.fn();
    const {getByTestId} = render(
      <Watched onVisible={onVisible} visibleFraction={0.5} visibleMs={1000} />
    );
    const element = getByTestId('watched');

    act(() => visibility.show(element, 0.4));
    act(() => void vi.advanceTimersByTime(2000));
    expect(onVisible).not.toHaveBeenCalled();

    act(() => visibility.show(element, 0.6));
    act(() => void vi.advanceTimersByTime(900));
    expect(onVisible).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(100));
    expect(onVisible).toHaveBeenCalledTimes(1);
  });

  it('starts counting again when the element leaves before the time is up', () => {
    const visibility = watchVisibility();
    const onVisible = vi.fn();
    const {getByTestId} = render(
      <Watched onVisible={onVisible} visibleFraction={0.5} visibleMs={1000} />
    );
    const element = getByTestId('watched');

    act(() => visibility.show(element, 1));
    act(() => void vi.advanceTimersByTime(600));
    act(() => visibility.show(element, 0.2));
    act(() => void vi.advanceTimersByTime(600));
    act(() => visibility.show(element, 1));
    act(() => void vi.advanceTimersByTime(600));
    expect(onVisible).not.toHaveBeenCalled();

    act(() => void vi.advanceTimersByTime(400));
    expect(onVisible).toHaveBeenCalledTimes(1);
  });

  it('counts an element taller than the screen once it fills that share of the screen', () => {
    const visibility = watchVisibility();
    const onVisible = vi.fn();
    const {getByTestId} = render(
      <Watched onVisible={onVisible} visibleFraction={0.5} visibleMs={1000} />
    );

    // 2,400 pixels tall, with 480 of them filling 60% of an 800-pixel screen.
    act(() => visibility.show(getByTestId('watched'), 0.2, {height: 2400, viewport: 800}));
    act(() => void vi.advanceTimersByTime(1000));

    expect(onVisible).toHaveBeenCalledTimes(1);
  });

  it('forgets a pending count when it stops watching', () => {
    const visibility = watchVisibility();
    const onVisible = vi.fn();
    const {getByTestId, unmount} = render(
      <Watched onVisible={onVisible} visibleFraction={0.5} visibleMs={1000} />
    );

    act(() => visibility.show(getByTestId('watched'), 1));
    unmount();
    act(() => void vi.advanceTimersByTime(2000));

    expect(onVisible).not.toHaveBeenCalled();
  });
});
