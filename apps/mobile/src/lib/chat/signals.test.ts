import { describe, expect, it } from 'vitest';
import { createOpenConversations } from './signals';

describe('openConversations', () => {
  it('keeps a conversation open until every screen holding it lets go, each once', () => {
    const open = createOpenConversations();
    const first = open.hold('k-1');
    const second = open.hold('k-1');
    first();
    first();
    expect(open.isOpen('k-1')).toBe(true);
    second();
    expect(open.isOpen('k-1')).toBe(false);
    expect(open.isOpen('k-2')).toBe(false);
  });
});
