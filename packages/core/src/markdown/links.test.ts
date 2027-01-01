import { describe, expect, it } from 'vitest';
import { extractBeaconMarkdown } from './extract';

// Cases the shared fixtures leave out because the web composer can't write them back exactly;
// crates/content/tests/links.rs checks the same.
describe('links', () => {
  it('leaves a URL in the text of a link shown as text as text', () => {
    const extract = extractBeaconMarkdown('[https://x.test/shown](javascript:x) [b](https://x.test/b)');
    expect(extract.links).toStrictEqual(['https://x.test/b']);
    expect(extract.plainText).toBe('https://x.test/shown b');
  });

  it('ends a URL after a hyphen where the text left by later URLs does', () => {
    // markdown-it's core rule finds a URL after a hyphen once inline parsing is done, when the
    // later URL has taken the `_` that could otherwise close emphasis after `#`.
    const extract = extractBeaconMarkdown('-https://x.test/a#_x https://x.test/b_');
    expect(extract.links).toStrictEqual(['https://x.test/a#_x', 'https://x.test/b_']);
  });

  it('keeps the brackets around an IPv6 host', () => {
    const extract = extractBeaconMarkdown(
      '<http://[::1]:8080/a> and http://[2001:db8::1]/b and [c](https://[::1]/c[d])',
    );
    expect(extract.links).toStrictEqual([
      'http://[::1]:8080/a',
      'http://[2001:db8::1]/b',
      'https://[::1]/c%5Bd%5D',
    ]);
  });
});
