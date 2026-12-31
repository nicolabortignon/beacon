import { shadows } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import { boxShadow } from './shadow';

describe('boxShadow', () => {
  it('turns Spectrum shadow layers into React Native box shadows, layer for layer', () => {
    expect(boxShadow(shadows.light.elevated)).toEqual(
      shadows.light.elevated.map((layer) => ({ offsetX: layer.x, offsetY: layer.y, blurRadius: layer.blur, spreadDistance: layer.spread, color: layer.color })),
    );
  });
});
