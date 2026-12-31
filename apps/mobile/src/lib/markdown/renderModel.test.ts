import { typeRamp } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import type { Inline } from '@beacon/core';
import { flattenInlines, headingVariant, isIndented, listMarker, safeLinkHref, type TextMarks, type TextRun } from './renderModel';

const text = (value: string): Inline => ({ type: 'text', text: value });
const strong = (...children: Inline[]): Inline => ({ type: 'strong', children });
const em = (...children: Inline[]): Inline => ({ type: 'em', children });
const del = (...children: Inline[]): Inline => ({ type: 'del', children });
const code = (value: string): Inline => ({ type: 'code', text: value });
const link = (href: string, ...children: Inline[]): Inline => ({ type: 'link', href, children });
const mention = (userId: string, name: string): Inline => ({ type: 'mention', userId, name });
const hashtag = (tag: string, written: string): Inline => ({ type: 'hashtag', tag, text: written });
const br: Inline = { type: 'break' };

const PLAIN: TextMarks = { strong: false, em: false, del: false, code: false };
const run = (value: string, marks: Partial<TextMarks> = {}): TextRun => ({ kind: 'text', text: value, ...PLAIN, ...marks });

const ADA = '0190a3c4-5e6f-7a8b-9c0d-1e2f3a4b5c6d';

describe('safeLinkHref', () => {
  it('allows http, https and mailto links, in any case, giving the scheme in lower case', () => {
    expect(safeLinkHref('https://example.com/a?b=c#d')).toBe('https://example.com/a?b=c#d');
    expect(safeLinkHref('http://intranet.example/')).toBe('http://intranet.example/');
    expect(safeLinkHref('mailto:ada@example.com')).toBe('mailto:ada@example.com');
    expect(safeLinkHref('HTTPS://Example.com/Path')).toBe('https://Example.com/Path');
    expect(safeLinkHref('MailTo:ada@example.com')).toBe('mailto:ada@example.com');
  });

  it('refuses other schemes and relative URLs', () => {
    for (const href of [
      'javascript:alert(1)',
      'JavaScript:alert(1)',
      'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
      'ftp://files.example.com/a.txt',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'intent://scan/#Intent;scheme=zxing;end',
      '/relative/path',
      '//example.com/no-scheme',
      'example.com',
      '#top',
      '',
    ]) {
      expect(safeLinkHref(href), href).toBeNull();
    }
  });

  it('refuses whitespace, control and invisible formatting characters anywhere', () => {
    for (const href of [
      ' https://example.com',
      'https://example.com ',
      'java\tscript:alert(1)',
      'java\nscript:alert(1)',
      '\u0000javascript:alert(1)',
      'https://exa mple.com',
      '\u00a0https://example.com',
      'https://example.com/\u0085',
      'https://exa\u200bmple.com',
      'https://example.com/\u202egnp.exe',
    ]) {
      expect(safeLinkHref(href), JSON.stringify(href)).toBeNull();
    }
  });
});

describe('flattenInlines', () => {
  it('gives each run the marks of every node around it', () => {
    expect(flattenInlines([text('a '), strong(text('b '), em(text('c')), text(' d')), text(' e')])).toEqual([
      run('a '),
      run('b ', { strong: true }),
      run('c', { strong: true, em: true }),
      run(' d', { strong: true }),
      run(' e'),
    ]);
  });

  it('merges neighbouring runs with the same marks, whatever the nesting order, and skips empty text', () => {
    expect(flattenInlines([em(strong(text('one '))), text(''), strong(em(text('two'))), strong(text(''))])).toEqual([
      run('one two', { strong: true, em: true }),
    ]);
  });

  it('combines strong and strikethrough', () => {
    expect(flattenInlines([del(strong(text('sold out'))), text(' and '), strong(del(text('gone')))])).toEqual([
      run('sold out', { strong: true, del: true }),
      run(' and '),
      run('gone', { strong: true, del: true }),
    ]);
  });

  it('marks inline code, keeping the marks around it', () => {
    expect(flattenInlines([text('Run '), strong(code('npm test'))])).toEqual([run('Run '), run('npm test', { strong: true, code: true })]);
  });

  it('turns line breaks into newlines in the surrounding text', () => {
    expect(flattenInlines([text('one'), br, text('two'), strong(text('three'), br, text('four'))])).toEqual([
      run('one\ntwo'),
      run('three\nfour', { strong: true }),
    ]);
  });

  it('makes a safe link one action run, with its styled text and that text as its label', () => {
    expect(
      flattenInlines([text('See '), em(link('https://example.com/setup', text('the '), strong(text('setup')), text(' guide'))), text('.')]),
    ).toEqual([
      run('See '),
      {
        kind: 'link',
        href: 'https://example.com/setup',
        label: 'the setup guide',
        showsDestination: false,
        children: [run('the ', { em: true }), run('setup', { em: true, strong: true }), run(' guide', { em: true })],
      },
      run('.'),
    ]);
  });

  it('shows the destination of a link without visible text, so it is never invisible or unnamed', () => {
    expect(flattenInlines([link('https://example.com/a'), link('mailto:ada@example.com', text(' '))])).toEqual([
      { kind: 'link', href: 'https://example.com/a', label: 'https://example.com/a', showsDestination: true, children: [run('https://example.com/a')] },
      { kind: 'link', href: 'mailto:ada@example.com', label: 'mailto:ada@example.com', showsDestination: true, children: [run('mailto:ada@example.com')] },
    ]);
  });

  it('renders a link with an unsafe destination as its text, with no action', () => {
    for (const href of ['javascript:alert(1)', 'data:text/html,hi', 'ftp://example.com', 'vbscript:x', '/relative', ' https://example.com']) {
      expect(flattenInlines([text('Do not '), link(href, text('click'), em(text(' here')))]), href).toEqual([
        run('Do not click'),
        run(' here', { em: true }),
      ]);
    }
  });

  it('turns links, mentions and hashtags nested in a link into text inside it', () => {
    const nested = link('https://a.example', text('see '), link('https://b.example', text('b')), text(', '), mention(ADA, 'Ada'), text(' '), hashtag('news', 'News'));
    expect(flattenInlines([nested])).toEqual([
      { kind: 'link', href: 'https://a.example', label: 'see b, @Ada #News', showsDestination: false, children: [run('see b, @Ada #News')] },
    ]);
  });

  it('shows mentions and hashtags with their prefix and carries what opening them needs', () => {
    expect(flattenInlines([text('Thanks '), strong(mention(ADA, 'Ada Lovelace')), text(' for '), hashtag('release', 'Release'), text('!')])).toEqual([
      run('Thanks '),
      { kind: 'mention', userId: ADA, name: 'Ada Lovelace', text: '@Ada Lovelace', ...PLAIN, strong: true },
      run(' for '),
      { kind: 'hashtag', tag: 'release', text: '#Release', ...PLAIN },
      run('!'),
    ]);
  });

  it('passes right-to-left text through unchanged', () => {
    expect(flattenInlines([text('שלום '), strong(text('עולם')), text(' \u200fمرحبا'), hashtag('חדשות', 'חדשות')])).toEqual([
      run('שלום '),
      run('עולם', { strong: true }),
      run(' \u200fمرحبا'),
      { kind: 'hashtag', tag: 'חדשות', text: '#חדשות', ...PLAIN },
    ]);
  });
});

describe('headingVariant', () => {
  it('sets every heading level in Switzer, larger than body text and smaller at each level', () => {
    const ramp = typeRamp.mobile;
    const sizes = ([1, 2, 3] as const).map((level) => {
      const style = ramp[headingVariant(level)];
      expect(style.font).toBe('sans');
      return style.fontSize;
    });
    expect(sizes[2]).toBeGreaterThan(ramp.bodySm.fontSize);
    expect(sizes[1]).toBeGreaterThan(sizes[2]);
    expect(sizes[0]).toBeGreaterThan(sizes[1]);
  });
});

describe('listMarker', () => {
  it('uses a bullet for unordered lists', () => {
    expect(listMarker(false, null, 0)).toBe('•');
    expect(listMarker(false, null, 7)).toBe('•');
  });

  it('numbers ordered lists from 1, or from their start number', () => {
    expect([0, 1, 2].map((index) => listMarker(true, null, index))).toEqual(['1.', '2.', '3.']);
    expect([0, 1].map((index) => listMarker(true, 5, index))).toEqual(['5.', '6.']);
    expect(listMarker(true, 0, 0)).toBe('0.');
  });
});

describe('isIndented', () => {
  it('indents quotes and lists up to four levels deep, then renders deeper ones flush', () => {
    expect([0, 1, 2, 3].map(isIndented)).toEqual([true, true, true, true]);
    expect([4, 5, 40].map(isIndented)).toEqual([false, false, false]);
  });
});
