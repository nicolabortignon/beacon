import { describe, expect, it } from 'vitest';
import { DOUBLE_TAP_ZOOM, clampIndex, isDoubleTap, positionLabel, zoomRectAt } from './viewer';

describe('positionLabel', () => {
  it('says where the person is among the images', () => {
    expect(positionLabel(1, 5)).toBe('Image 2 of 5');
    expect(positionLabel(0, 1)).toBe('Image 1 of 1');
  });
});

describe('clampIndex', () => {
  it('keeps an index among the images', () => {
    expect(clampIndex(-1, 3)).toBe(0);
    expect(clampIndex(3, 3)).toBe(2);
    expect(clampIndex(1, 3)).toBe(1);
    expect(clampIndex(2.6, 3)).toBe(2);
  });
});

describe('isDoubleTap', () => {
  const tap = (time: number, x = 100, y = 100) => ({ time, x, y });

  it('is a second tap soon after the first, close to it', () => {
    expect(isDoubleTap(tap(1000), tap(1250))).toBe(true);
  });

  it('isn’t a first tap, a slow second tap or one far away', () => {
    expect(isDoubleTap(null, tap(1000))).toBe(false);
    expect(isDoubleTap(tap(1000), tap(1400))).toBe(false);
    expect(isDoubleTap(tap(1000), tap(1100, 180, 100))).toBe(false);
  });
});

describe('zoomRectAt', () => {
  it('zooms in around the tap', () => {
    const rect = zoomRectAt(200, 300, 400, 600);
    expect(rect.width).toBeCloseTo(400 / DOUBLE_TAP_ZOOM);
    expect(rect.height).toBeCloseTo(600 / DOUBLE_TAP_ZOOM);
    expect(rect.x + rect.width / 2).toBeCloseTo(200);
    expect(rect.y + rect.height / 2).toBeCloseTo(300);
  });

  it('keeps the area inside the image near its edges', () => {
    expect(zoomRectAt(0, 0, 400, 600)).toMatchObject({ x: 0, y: 0 });
    const corner = zoomRectAt(400, 600, 400, 600);
    expect(corner.x + corner.width).toBeCloseTo(400);
    expect(corner.y + corner.height).toBeCloseTo(600);
  });
});
