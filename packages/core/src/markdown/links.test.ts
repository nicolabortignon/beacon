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
});
