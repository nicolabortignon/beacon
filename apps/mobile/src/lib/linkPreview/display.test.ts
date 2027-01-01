import { describe, expect, it } from 'vitest';
import { siteHost, webHref } from './display';

describe('webHref', () => {
  it('opens web addresses', () => {
    expect(webHref('https://example.org/launch?utm=x#top')).toBe('https://example.org/launch?utm=x#top');
    expect(webHref('HTTP://Example.org/')).toBe('http://Example.org/');
  });

  it('opens nothing else, whatever the preview says', () => {
    expect(webHref('javascript:alert(1)')).toBeNull();
    expect(webHref('mailto:ada@example.org')).toBeNull();
    expect(webHref('ftp://files.example.org/report.pdf')).toBeNull();
    expect(webHref('data:text/html,<p>hi</p>')).toBeNull();
    expect(webHref('/api/v1/media/m-1/full')).toBeNull();
    expect(webHref('')).toBeNull();
  });
});

describe('siteHost', () => {
  it('names the site by its host when it gave no name', () => {
    expect(siteHost('https://www.example.org/news/launch')).toBe('www.example.org');
    expect(siteHost('http://intranet.example:8080/')).toBe('intranet.example');
    expect(siteHost('not an address')).toBe('not an address');
  });
});
