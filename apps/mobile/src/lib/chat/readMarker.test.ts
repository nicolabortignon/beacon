import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messageId } from '../../test/chatFixtures';
import { createReadMarker } from './readMarker';

function setup(lastRead: string | null = null) {
  const sent: string[] = [];
  const answers: ((ok: boolean) => void)[] = [];
  const marker = createReadMarker({
    lastRead,
    send: (upTo) =>
      new Promise((resolve) => {
        sent.push(upTo);
        answers.push(resolve);
      }),
  });
  const answer = async (ok = true) => {
    answers.shift()?.(ok);
    await vi.advanceTimersByTimeAsync(0);
  };
  return { marker, sent, answer };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('createReadMarker', () => {
  it('sends the first mark at once, then at most one a second, with the newest', async () => {
    const { marker, sent, answer } = setup();
    marker.mark(messageId(1));
    expect(sent).toEqual([messageId(1)]);
    marker.mark(messageId(2));
    marker.mark(messageId(3));
    await answer();
    expect(sent).toEqual([messageId(1)]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toEqual([messageId(1), messageId(3)]);
  });

  it('waits for the answer before the next', async () => {
    const { marker, sent, answer } = setup();
    marker.mark(messageId(1));
    marker.mark(messageId(2));
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toEqual([messageId(1)]);
    await answer();
    expect(sent).toEqual([messageId(1), messageId(2)]);
  });

  it('sends nothing for what was read already, marked, or on its way', async () => {
    const { marker, sent, answer } = setup(messageId(5));
    marker.mark(messageId(4));
    marker.mark(messageId(5));
    expect(sent).toEqual([]);
    marker.mark(messageId(6));
    marker.mark(messageId(6));
    await answer();
    await vi.advanceTimersByTimeAsync(1000);
    marker.mark(messageId(6));
    expect(sent).toEqual([messageId(6)]);
  });

  it('sends a mark again after it failed', async () => {
    const { marker, sent, answer } = setup();
    marker.mark(messageId(1));
    await answer(false);
    await vi.advanceTimersByTimeAsync(1000);
    marker.mark(messageId(1));
    expect(sent).toEqual([messageId(1), messageId(1)]);
  });

  it('drops a waiting mark once stopped', async () => {
    const { marker, sent, answer } = setup();
    marker.mark(messageId(1));
    marker.mark(messageId(2));
    marker.stop();
    await answer();
    await vi.advanceTimersByTimeAsync(1000);
    marker.mark(messageId(3));
    expect(sent).toEqual([messageId(1)]);
  });
});
