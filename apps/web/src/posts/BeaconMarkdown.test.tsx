import type {Block, Inline} from '@beacon/core';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {render, screen, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {measure} from '../ui/layout' with {type: 'macro'};
import {BeaconMarkdown} from './BeaconMarkdown';

// These tests build ASTs by hand to pin details of the rendering. BeaconMarkdown.fixtures.test.tsx
// runs the renderer over every case of the shared fixtures.

const text = (value: string): Inline => ({type: 'text', text: value});
const PHOTO = '01940000-0000-7000-8000-00000000000a';
const paragraph = (...children: Inline[]): Block => ({type: 'paragraph', children});

// The atomic class the style macro gives a style of one property (leaving out its per-style marker
// class): `display: flex`, and the readable measure (`measure()` in ui/layout.ts, 66ch).
const classOf = (styles: string) =>
  styles.split(/\s+/).find(name => name !== '' && !name.startsWith('-macro'))!;
const FLEX = classOf(style({display: 'flex'}));
const MEASURE = classOf(style({...measure()}));

function renderBlocks(...blocks: Block[]) {
  return render(<BeaconMarkdown blocks={blocks} />).container;
}

describe('BeaconMarkdown', () => {
  it('renders paragraphs with emphasis, strikethrough, code and line breaks', () => {
    const container = renderBlocks(
      paragraph(
        {type: 'strong', children: [text('Bold')]},
        text(' and '),
        {type: 'em', children: [text('italic '), {type: 'del', children: [text('gone')]}]},
        {type: 'break'},
        {type: 'code', text: 'npm test'}
      )
    );

    const p = container.querySelector('p');
    expect(p?.querySelector('strong')?.textContent).toBe('Bold');
    expect(p?.querySelector('em del')?.textContent).toBe('gone');
    expect(p?.querySelector('br')).not.toBeNull();
    expect(p?.querySelector('code')?.textContent).toBe('npm test');
  });

  it('starts headings at level 3, under the page’s own headings', () => {
    renderBlocks(
      {type: 'heading', level: 1, children: [text('Launch')]},
      {type: 'heading', level: 2, children: [text('Plan')]},
      {type: 'heading', level: 3, children: [text('Risks')]}
    );

    expect(screen.getByRole('heading', {level: 3, name: 'Launch'})).toBeDefined();
    expect(screen.getByRole('heading', {level: 4, name: 'Plan'})).toBeDefined();
    expect(screen.getByRole('heading', {level: 5, name: 'Risks'})).toBeDefined();
  });

  it('gives each heading level its own type style, not the browser’s', () => {
    // Without a type style, `###` came out as the browser's h5: 13px, smaller than the text.
    renderBlocks(
      {type: 'heading', level: 1, children: [text('Launch')]},
      {type: 'heading', level: 2, children: [text('Plan')]},
      {type: 'heading', level: 3, children: [text('Risks')]},
      paragraph(text('Body'))
    );
    const classesOf = (element: Element) => new Set(element.className.split(/\s+/));
    const [one, two, three] = ['Launch', 'Plan', 'Risks'].map(name =>
      classesOf(screen.getByRole('heading', {name}))
    );
    const body = classesOf(screen.getByText('Body'));

    expect(one).not.toEqual(two);
    expect(two).not.toEqual(three);
    expect(one).not.toEqual(three);
    // The smallest heading still has a style beyond the paragraph's spacing.
    expect(three!.size).toBeGreaterThan(body.size);
  });

  it('shows bullets on unordered lists and numbers on ordered ones', () => {
    // Items laid out with `display: flex` lose their marker, and a numbered list its numbers.
    const container = renderBlocks(
      {type: 'list', ordered: true, start: null, items: [[paragraph(text('First'))]]},
      {type: 'list', ordered: false, start: null, items: [[paragraph(text('Point'))]]}
    );
    const classesOf = (selector: string) =>
      new Set(container.querySelector(selector)!.className.split(/\s+/).filter(Boolean));

    for (const selector of ['ol > li', 'ul > li']) {
      expect(classesOf(selector).has(FLEX)).toBe(false);
    }
    // Numbers and bullets are different list styles.
    expect(classesOf('ol')).not.toEqual(classesOf('ul'));
  });

  it('renders quotes, nested and numbered lists, code blocks and dividers', () => {
    const container = renderBlocks(
      {type: 'quote', children: [paragraph(text('Quoted'))]},
      {
        type: 'list',
        ordered: true,
        start: 3,
        items: [
          [paragraph(text('Third'))],
          [
            paragraph(text('Fourth')),
            {type: 'list', ordered: false, start: null, items: [[paragraph(text('Nested'))]]}
          ]
        ]
      },
      {type: 'code', lang: 'ts', text: 'const a = 1;\n<b>not markup</b>'},
      {type: 'divider'}
    );

    expect(container.querySelector('blockquote')?.textContent).toBe('Quoted');
    const ordered = container.querySelector('ol');
    expect(ordered?.getAttribute('start')).toBe('3');
    expect(within(ordered!).getAllByRole('listitem')).toHaveLength(3);
    expect(ordered?.querySelector('li ul li')?.textContent).toBe('Nested');
    const code = container.querySelector('pre code');
    expect(code?.textContent).toBe('const a = 1;\n<b>not markup</b>');
    expect(container.querySelector('pre b')).toBeNull();
    expect(container.querySelector('hr')).not.toBeNull();
  });

  it('keeps text blocks to a readable line length, and lets code and dividers run wide', () => {
    const container = renderBlocks(
      paragraph(text('A paragraph')),
      {type: 'heading', level: 1, children: [text('A heading')]},
      {type: 'quote', children: [paragraph(text('Quoted'))]},
      {type: 'list', ordered: true, start: null, items: [[paragraph(text('First'))]]},
      {type: 'list', ordered: false, start: null, items: [[paragraph(text('Point'))]]},
      {type: 'code', lang: null, text: 'const measure = 66;'},
      {type: 'divider'}
    );
    const hasMeasure = (selector: string) =>
      container.querySelector(selector)!.className.split(/\s+/).includes(MEASURE);

    for (const selector of ['p', 'h3', 'blockquote', 'ol', 'ul']) {
      expect(hasMeasure(selector), selector).toBe(true);
    }
    for (const selector of ['pre', 'hr']) {
      expect(hasMeasure(selector), selector).toBe(false);
    }
  });

  it('sets dir="auto" on every block, so right-to-left text reads correctly', () => {
    const container = renderBlocks(
      paragraph(text('שלום עולם')),
      {type: 'heading', level: 2, children: [text('مرحبا')]},
      {type: 'list', ordered: false, start: null, items: [[paragraph(text('אחת'))]]}
    );

    for (const element of container.querySelectorAll('p, h4, ul, li')) {
      expect(element.getAttribute('dir')).toBe('auto');
    }
  });

  it('links mentions to profiles and hashtags to their feeds', () => {
    renderBlocks(
      paragraph(
        {type: 'mention', userId: '0190a5d2-0000-7000-8000-000000000003', name: 'Theo Mensah'},
        text(' see '),
        {type: 'hashtag', tag: 'café', text: 'Café'}
      )
    );

    expect(screen.getByRole('link', {name: '@Theo Mensah'}).getAttribute('href')).toBe(
      '/people/0190a5d2-0000-7000-8000-000000000003'
    );
    expect(screen.getByRole('link', {name: '#Café'}).getAttribute('href')).toBe(
      `/hashtags/${encodeURIComponent('café')}`
    );
  });

  it('opens links to other sites in a new tab, without a referrer or opener', () => {
    renderBlocks(
      paragraph({type: 'link', href: 'https://docs.example/guide', children: [text('the guide')]})
    );

    const link = screen.getByRole('link', {name: 'the guide (opens in a new tab)'});
    expect(link.getAttribute('href')).toBe('https://docs.example/guide');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    // Inline, as a paragraph may hold: a div there is invalid HTML.
    expect(within(link).getByText('(opens in a new tab)').tagName).toBe('SPAN');
  });

  it('keeps mailto: links in the same tab', () => {
    renderBlocks(
      paragraph({type: 'link', href: 'mailto:help@northwind.example', children: [text('Email us')]})
    );

    const link = screen.getByRole('link', {name: 'Email us'});
    expect(link.getAttribute('href')).toBe('mailto:help@northwind.example');
    expect(link.getAttribute('target')).toBeNull();
  });

  it('shows the text of a link with any other destination, never the link', () => {
    const container = renderBlocks(
      paragraph(
        {type: 'link', href: 'javascript:alert(1)', children: [text('click me')]},
        text(' '),
        {type: 'link', href: 'data:text/html,hi', children: [text('or me')]}
      )
    );

    expect(screen.queryByRole('link')).toBeNull();
    expect(container.textContent).toBe('click me or me');
  });

  it('shows HTML in text as text', () => {
    const container = renderBlocks(paragraph(text('<img src=x onerror=alert(1)>')));

    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe('<img src=x onerror=alert(1)>');
  });

  it('draws image blocks with the image renderer, wherever they are', () => {
    const image = (alt: string): Block => ({type: 'image', attachmentId: PHOTO, alt});
    const {container} = render(
      <BeaconMarkdown
        blocks={[
          paragraph(text('Before')),
          image('The office'),
          {type: 'quote', children: [image('Quoted')]},
          paragraph(text('After'))
        ]}
        renderImage={(block, key) => (
          <figure key={key} data-attachment={block.attachmentId}>
            {block.alt}
          </figure>
        )}
      />
    );

    const figures = [...container.querySelectorAll('figure')];
    expect(figures.map(figure => figure.textContent)).toEqual(['The office', 'Quoted']);
    expect(figures.every(figure => figure.dataset.attachment === PHOTO)).toBe(true);
    expect(container.querySelector('blockquote figure')).not.toBeNull();
  });

  it('shows an image block as its alt text where there is no image to show', () => {
    const container = renderBlocks(
      paragraph(text('Before')),
      {type: 'image', attachmentId: PHOTO, alt: 'The new office'},
      {type: 'image', attachmentId: PHOTO, alt: ''}
    );

    expect([...container.querySelectorAll('p')].map(p => p.textContent)).toEqual([
      'Before',
      'The new office'
    ]);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('p:last-child')?.getAttribute('dir')).toBe('auto');
  });
});
