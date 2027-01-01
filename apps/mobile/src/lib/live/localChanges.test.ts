import { describe, expect, it } from 'vitest';
import { createLocalChanges, localChangeKeys } from './localChanges';

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('local changes', () => {
  it('counts a change from its start until it ends', () => {
    const changes = createLocalChanges();
    const key = localChangeKeys.comments('p-1');
    expect(changes.has(key)).toBe(false);
    const end = changes.begin(key);
    expect(changes.has(key)).toBe(true);
    expect(changes.has(localChangeKeys.comments('p-2'))).toBe(false);
    end();
    expect(changes.has(key)).toBe(false);
  });

  it('waits for every change to the same thing, and ending one twice counts once', () => {
    const changes = createLocalChanges();
    const key = localChangeKeys.reaction('post', 'p-1');
    const first = changes.begin(key);
    const second = changes.begin(key);
    first();
    first();
    expect(changes.has(key)).toBe(true);
    second();
    expect(changes.has(key)).toBe(false);
  });

  it('says when the changes to a thing have settled', async () => {
    const changes = createLocalChanges();
    const key = localChangeKeys.deletingComment('c-1');
    const end = changes.begin(key);
    let settled = false;
    void changes.settled(key).then(() => {
      settled = true;
    });
    await flush();
    expect(settled).toBe(false);
    end();
    await flush();
    expect(settled).toBe(true);
    // Nothing on its way: settled at once.
    await expect(changes.settled(localChangeKeys.comments('p-9'))).resolves.toBeUndefined();
  });

  it('names posts and comments apart', () => {
    expect(localChangeKeys.reaction('post', 'x')).not.toBe(localChangeKeys.reaction('comment', 'x'));
  });
});
