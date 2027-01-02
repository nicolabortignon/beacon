import { describe, expect, it } from 'vitest';
import { avatarPhoto, avatarPhotoStyle, type AvatarPhoto } from './avatarModel';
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

describe('avatarModel', () => {
  it('is pure, so it runs in Node: no React Native or expo-image at run time', () => {
    expect(avatarModelSource).not.toMatch(/from 'react-native'/);
    expect(avatarModelSource).not.toMatch(/from 'expo-image'/);
  });
});
