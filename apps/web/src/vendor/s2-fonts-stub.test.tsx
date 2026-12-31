import {Provider} from '@react-spectrum/s2';
import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

// Unstubbed, S2's Provider preloads Adobe's font for most locales and adds the font service's
// script for Japanese, Korean and Chinese. See plugins/stub-s2-fonts.ts.
describe("S2's Provider with its font loader stubbed out", () => {
  it.each(['en-US', 'ja-JP'])('adds no preload link or script to the page head (%s)', locale => {
    render(
      <Provider locale={locale}>
        <p>Beacon</p>
      </Provider>
    );

    expect(screen.getByText('Beacon')).toBeDefined();
    expect(document.head.querySelector('link[rel="preload"]')).toBeNull();
    expect(document.head.querySelector('script')).toBeNull();
  });
});
