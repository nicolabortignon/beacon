// Spectrum's drop shadows for React Native: each layer becomes one box shadow, so the token values
// are used as they are rather than approximated. Pure, so it can be unit-tested in Node.

import type { ShadowLayer } from '@beacon/tokens';
import type { BoxShadowValue } from 'react-native';

/** A `boxShadow` style value from Spectrum shadow layers, e.g. `boxShadow(theme.shadows.elevated)`. */
export function boxShadow(layers: readonly ShadowLayer[]): BoxShadowValue[] {
  return layers.map((layer) => ({ offsetX: layer.x, offsetY: layer.y, blurRadius: layer.blur, spreadDistance: layer.spread, color: layer.color }));
}
