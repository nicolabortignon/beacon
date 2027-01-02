import { colors } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import { ACTIVE_NOW_TEXT, avatarPhoto, avatarPhotoStyle, presenceDot, presenceLabel, type AvatarPhoto } from './avatarModel';
import avatarModelSource from './avatarModel.ts?raw';

const PHOTO: AvatarPhoto = {
  uri: 'https://beacon.example.com/api/v1/media/0190a3c4-5e6f-7a8b-9c0d-1e2f3a4b5c6d/thumb',
  headers: { Authorization: 'Bearer tok_123' },
};

describe('avatarPhoto', () => {
  it('draws the photo it’s given, as it is, so its headers go with the request', () => {
    expect(avatarPhoto(PHOTO, null)).toBe(PHOTO);
    expect(avatarPhoto({ uri: PHOTO.uri }, null)).toEqual({ uri: PHOTO.uri });
  });

  it('shows the initials alone without a photo, or with one that has no address', () => {
    expect(avatarPhoto(null, null)).toBeNull();
    expect(avatarPhoto(undefined, null)).toBeNull();
    expect(avatarPhoto({ uri: '' }, null)).toBeNull();
    expect(avatarPhoto({ uri: '   ' }, null)).toBeNull();
  });

  it('goes back to the initials once the photo has failed to load (a replaced or removed photo answers 404)', () => {
    expect(avatarPhoto(PHOTO, PHOTO.uri)).toBeNull();
  });

  it('tries a new photo after an old one failed: a new photo is a new address', () => {
    const replaced = { ...PHOTO, uri: PHOTO.uri.replace('0190a3c4', '0190ffff') };
    expect(avatarPhoto(replaced, PHOTO.uri)).toBe(replaced);
  });
});

describe('avatarPhotoStyle', () => {
  it('lays the photo over the initials, the circle’s size, clipped to the circle', () => {
    expect(avatarPhotoStyle(44)).toEqual({ position: 'absolute', top: 0, left: 0, width: 44, height: 44, borderRadius: 22 });
    expect(avatarPhotoStyle(88)).toMatchObject({ width: 88, height: 88, borderRadius: 44 });
    expect(avatarPhotoStyle(20)).toMatchObject({ width: 20, height: 20, borderRadius: 10 });
  });
});

describe('presenceDot', () => {
  it('sits at the bottom right, in the positive colour, ringed in what the avatar sits on', () => {
    for (const scheme of ['light', 'dark'] as const) {
      const c = colors[scheme];
      expect(presenceDot(c, 40)).toEqual({
        position: 'absolute',
        right: 0,
        bottom: 0,
        width: 14,
        height: 14,
        borderRadius: 7,
        borderWidth: 2,
        borderColor: c.backgroundBase,
        backgroundColor: c.positiveVisual,
      });
      expect(presenceDot(c, 40, 'layer1').borderColor).toBe(c.backgroundLayer1);
      expect(presenceDot(c, 40, 'elevated').borderColor).toBe(c.backgroundElevated);
    }
  });

  it('grows with the avatar within S2’s status dots (8 to 14 inside the ring)', () => {
    const c = colors.light;
    expect(presenceDot(c, 20).width).toBe(12);
    expect(presenceDot(c, 32).width).toBe(12);
    expect(presenceDot(c, 44).width).toBe(15);
    expect(presenceDot(c, 88).width).toBe(18);
  });
});

describe('presenceLabel', () => {
  it('says "active now" after the name of someone active, and only the name otherwise', () => {
    expect(ACTIVE_NOW_TEXT).toBe('Active now');
    expect(presenceLabel('Ada Lovelace', true)).toBe('Ada Lovelace, active now');
    expect(presenceLabel('Ada Lovelace', false)).toBe('Ada Lovelace');
  });
});

describe('avatarModel', () => {
  it('is pure, so it runs in Node: no React Native or expo-image at run time', () => {
    expect(avatarModelSource).not.toMatch(/from 'react-native'/);
    expect(avatarModelSource).not.toMatch(/from 'expo-image'/);
  });
});
