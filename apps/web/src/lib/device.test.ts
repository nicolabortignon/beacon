import {describe, expect, it} from 'vitest';
import {describeDevice} from './device';

const web = (userAgent: string | null) => describeDevice({client: 'web', userAgent});

describe('describeDevice', () => {
  it('names the browser and operating system', () => {
    expect(
      web(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15'
      )
    ).toBe('Safari on macOS');
    expect(
      web('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:134.0) Gecko/20100101 Firefox/134.0')
    ).toBe('Firefox on Windows');
    expect(
      web(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'
      )
    ).toBe('Edge on Windows');
    expect(
      web(
        'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
      )
    ).toBe('Chrome on Android');
    expect(
      web(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1'
      )
    ).toBe('Chrome on iOS');
  });

  it('calls mobile sessions the Beacon app', () => {
    expect(describeDevice({client: 'mobile', userAgent: 'Beacon/0.0.2 (iOS 19.1)'})).toBe(
      'Beacon app on iOS'
    );
    expect(describeDevice({client: 'mobile', userAgent: null})).toBe('Beacon app');
  });

  it('falls back when the browser is unknown', () => {
    expect(web('curl/8.7.1')).toBe('Unknown browser');
    expect(web(null)).toBe('Unknown browser');
    expect(web('SomeBrowser/1.0 (X11; Linux x86_64)')).toBe('Browser on Linux');
  });
});
