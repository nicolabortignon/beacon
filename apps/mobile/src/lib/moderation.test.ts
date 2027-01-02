import { describe, expect, it } from 'vitest';
import type { ApiError } from './api';
import { isRemovedByModerator } from './moderation';

const http = (status: number, code: Extract<ApiError, { kind: 'http' }>['code']): ApiError => ({
  kind: 'http',
  status,
  code,
  title: null,
  detail: null,
  fieldErrors: [],
  retryAfterSeconds: null,
});

describe('isRemovedByModerator', () => {
  it('is Beacon’s 410 content_removed', () => {
    expect(isRemovedByModerator(http(410, 'content_removed'))).toBe(true);
  });

  it('isn’t a proxy’s bare 410, a post that isn’t there, or no answer', () => {
    expect(isRemovedByModerator(http(410, null))).toBe(false);
    expect(isRemovedByModerator(http(404, 'not_found'))).toBe(false);
    expect(isRemovedByModerator({ kind: 'network' })).toBe(false);
  });
});
