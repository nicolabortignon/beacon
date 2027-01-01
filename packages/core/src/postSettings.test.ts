import { describe, expect, it } from 'vitest';
import { type PostSettings, postSettingsOf, withSetting } from './postSettings';

const none: PostSettings = { saved: false, following: false, muted: false };

describe('withSetting', () => {
  it('saves and removes from saved without touching the rest', () => {
    const following = { ...none, following: true };
    expect(withSetting(following, 'saved', true)).toEqual({ ...following, saved: true });
    expect(withSetting({ ...following, saved: true }, 'saved', false)).toEqual(following);
  });

  it('follows, unmuting a muted post, as the server does', () => {
    expect(withSetting(none, 'following', true)).toEqual({ ...none, following: true });
    expect(withSetting({ ...none, muted: true }, 'following', true)).toEqual({
      ...none,
      following: true,
    });
  });

  it('unfollows, leaving a muted post muted', () => {
    expect(withSetting({ ...none, following: true }, 'following', false)).toEqual(none);
    const muted = { ...none, muted: true };
    expect(withSetting(muted, 'following', false)).toEqual(muted);
  });

  it('mutes, which unfollows, and unmutes, leaving following to the server', () => {
    const saved = { ...none, saved: true, following: true };
    expect(withSetting(saved, 'muted', true)).toEqual({
      saved: true,
      following: false,
      muted: true,
    });
    expect(withSetting({ ...none, muted: true }, 'muted', false)).toEqual(none);
  });
});

describe('postSettingsOf', () => {
  it('takes the three settings from a post’s viewer fields', () => {
    const viewer = {
      canEdit: true,
      canDelete: true,
      canPin: false,
      canComment: true,
      canReact: true,
      canSeeSeenBy: false,
      saved: true,
      following: false,
      muted: true,
    };
    expect(postSettingsOf(viewer)).toEqual({ saved: true, following: false, muted: true });
  });
});
