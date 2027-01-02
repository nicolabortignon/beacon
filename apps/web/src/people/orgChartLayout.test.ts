import type {OrgChartPerson} from '@beacon/core';
import {describe, expect, it} from 'vitest';
import {
  AVATAR_HIDE_BELOW,
  AVATAR_SHOW_ABOVE,
  type Box,
  CARD_HEIGHT,
  CARD_WIDTH,
  type ChartLayout,
  INDENT,
  initialsShown,
  layoutChart,
  type LayoutMode,
  listFitWidth,
  MIN_CARD_WIDTH,
  MIN_INDENT,
  PADDING,
  ROW_HEIGHT
} from './orgChartLayout';
import type {ChartNode, PersonNode} from './orgChartTree';

function person(id: string): OrgChartPerson {
  return {id, displayName: id, jobTitle: null, department: null, photo: null, reportCount: 0};
}

/** A person row; with children, an open branch. */
function p(key: string, level: number, children: ChartNode[] = []): PersonNode {
  return {
    kind: 'person',
    key,
    level,
    person: {...person(key), reportCount: children.length},
    expanded: children.length > 0,
    children
  };
}

/** Every row in reading order (the tree's DOM order). */
function rows(nodes: ChartNode[]): ChartNode[] {
  return nodes.flatMap(node => [node, ...(node.kind === 'person' ? rows(node.children) : [])]);
}

function box(layout: ChartLayout, key: string): Box {
  const found = layout.boxes.get(key);
  if (!found) throw new Error(`no box for ${key}`);
  return found;
}

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** Checks what every layout must hold: each row placed, inside the chart, none overlapping. */
function expectSound(nodes: ChartNode[], layout: ChartLayout) {
  const all = rows(nodes);
  expect(layout.boxes.size).toBe(all.length);
  const boxes = all.map(node => box(layout, node.key));
  for (const [index, a] of boxes.entries()) {
    expect(a.x).toBeGreaterThanOrEqual(PADDING);
    expect(a.y).toBeGreaterThanOrEqual(PADDING);
    expect(a.x + a.width).toBeLessThanOrEqual(layout.width - PADDING);
    expect(a.y + a.height).toBeLessThanOrEqual(layout.height - PADDING);
    for (const b of boxes.slice(index + 1)) expect(overlaps(a, b)).toBe(false);
  }
  // Reports always sit below their manager.
  for (const node of all) {
    if (node.kind !== 'person') continue;
    const manager = box(layout, node.key);
    for (const child of node.children) {
      expect(box(layout, child.key).y).toBeGreaterThan(manager.y + manager.height);
    }
  }
}

/** A deterministic, irregular tree: `breadth` people per level, some branches open. */
function bigTree(depth: number, breadth: number, prefix = '', level = 1): ChartNode[] {
  return Array.from({length: breadth}, (_, index) => {
    const key = `${prefix}${index}`;
    const open = depth > 1 && (index + level) % 3 !== 1;
    return p(key, level, open ? bigTree(depth - 1, breadth - (index % 2), `${key}/`, level + 1) : []);
  });
}

describe('layoutChart', () => {
  it('places a lone person inside the padding', () => {
    for (const mode of ['chart', 'list'] as LayoutMode[]) {
      const layout = layoutChart([p('a', 1)], mode);

      expect(box(layout, 'a')).toEqual({
        x: PADDING,
        y: PADDING,
        width: CARD_WIDTH,
        height: CARD_HEIGHT
      });
      expect(layout.width).toBe(CARD_WIDTH + 2 * PADDING);
      expect(layout.height).toBe(CARD_HEIGHT + 2 * PADDING);
      expect(layout.connectors).toEqual([]);
    }
  });

  it('stacks reports in a column under their manager when none of their branches is open', () => {
    const nodes = [p('a', 1, [p('a/b', 2), p('a/c', 2), p('a/d', 2)])];
    const layout = layoutChart(nodes, 'chart');

    const [b, c, d] = ['a/b', 'a/c', 'a/d'].map(key => box(layout, key));
    expect(new Set([b?.x, c?.x, d?.x])).toEqual(new Set([PADDING + INDENT]));
    expect(b!.y).toBeLessThan(c!.y);
    expect(c!.y).toBeLessThan(d!.y);
    expect(layout.width).toBe(INDENT + CARD_WIDTH + 2 * PADDING);
    expect(layout.connectors).toHaveLength(1);
    expectSound(nodes, layout);
  });

  it('sets open branches side by side, with their manager centred above them', () => {
    const nodes = [
      p('a', 1, [p('a/b', 2, [p('a/b/x', 3)]), p('a/c', 2, [p('a/c/y', 3), p('a/c/z', 3)])])
    ];
    const layout = layoutChart(nodes, 'chart');

    const [a, b, c] = ['a', 'a/b', 'a/c'].map(key => box(layout, key));
    expect(b!.y).toBe(c!.y);
    expect(b!.x + b!.width).toBeLessThan(c!.x);
    const middle = (b!.x + c!.x + CARD_WIDTH) / 2;
    expect(a!.x + CARD_WIDTH / 2).toBe(middle);
    expect(layout.connectors).toHaveLength(3);
    expectSound(nodes, layout);
  });

  it('keeps reading order left to right: runs of closed colleagues stack between open branches', () => {
    const nodes = [
      p('a', 1, [
        p('a/1', 2),
        p('a/2', 2),
        p('a/3', 2, [p('a/3/x', 3)]),
        p('a/4', 2),
        p('a/5', 2)
      ])
    ];
    const layout = layoutChart(nodes, 'chart');

    const at = (key: string) => box(layout, key);
    expect(at('a/1').x).toBe(at('a/2').x);
    expect(at('a/1').y).toBeLessThan(at('a/2').y);
    expect(at('a/2').x).toBeLessThan(at('a/3').x);
    expect(at('a/3').x).toBeLessThan(at('a/4').x);
    expect(at('a/4').x).toBe(at('a/5').x);
    expect(at('a/4').y).toBeLessThan(at('a/5').y);
    expectSound(nodes, layout);
  });

  it('indents every level in the list layout, one row under another in reading order', () => {
    const nodes = [p('a', 1, [p('a/b', 2, [p('a/b/c', 3)]), p('a/d', 2)]), p('e', 1)];
    const layout = layoutChart(nodes, 'list');

    const order = rows(nodes).map(node => box(layout, node.key));
    for (const [index, node] of rows(nodes).entries()) {
      expect(order[index]!.x).toBe(PADDING + (node.level - 1) * INDENT);
      if (index > 0) expect(order[index]!.y).toBeGreaterThan(order[index - 1]!.y);
    }
    expect(layout.width).toBe(2 * INDENT + CARD_WIDTH + 2 * PADDING);
    expect(layout.connectors).toHaveLength(2);
    expectSound(nodes, layout);
  });

  it('gives "Show more", loading and error rows a shorter box', () => {
    const nodes: ChartNode[] = [
      p('a', 1, [{kind: 'loading', key: 'a/~loading', level: 2, managerId: 'a'}]),
      {kind: 'more', key: '~more', level: 1, managerId: null, cursor: 'c', shown: 0, total: null}
    ];
    for (const mode of ['chart', 'list'] as LayoutMode[]) {
      const layout = layoutChart(nodes, mode);
      expect(box(layout, 'a/~loading').height).toBe(ROW_HEIGHT);
      expect(box(layout, '~more').height).toBe(ROW_HEIGHT);
      expectSound(nodes, layout);
    }
  });

  it('lays out big irregular trees soundly in both layouts', () => {
    const nodes = bigTree(5, 5);
    expect(rows(nodes).length).toBeGreaterThan(100);
    const chart = layoutChart(nodes, 'chart');
    const list = layoutChart(nodes, 'list');

    expectSound(nodes, chart);
    expectSound(nodes, list);
    // The list is never wider than its deepest level needs.
    expect(list.width).toBe(4 * INDENT + CARD_WIDTH + 2 * PADDING);
  });

  it('grows rows to their measured heights, pushing the rows after them down', () => {
    const nodes = [p('a', 1, [p('a/b', 2), p('a/c', 2)]), p('d', 1)];
    const heights = new Map([
      ['a/b', 150],
      ['d', 120]
    ]);
    for (const mode of ['chart', 'list'] as LayoutMode[]) {
      const estimated = layoutChart(nodes, mode);
      const measured = layoutChart(nodes, mode, {heights});

      expect(box(measured, 'a/b').height).toBe(150);
      expect(box(measured, 'a/c').y - box(estimated, 'a/c').y).toBe(150 - CARD_HEIGHT);
      // Rows not measured yet keep their estimate.
      expect(box(measured, 'a').height).toBe(CARD_HEIGHT);
      expectSound(nodes, measured);
    }
    // In the list, everything under a taller row moves down with it.
    const list = layoutChart(nodes, 'list', {heights});
    expect(box(list, 'd').y - box(layoutChart(nodes, 'list'), 'd').y).toBe(150 - CARD_HEIGHT);
    expect(box(list, 'd').height).toBe(120);
  });

  it('never makes a row shorter than its minimum', () => {
    const layout = layoutChart([p('a', 1)], 'list', {heights: new Map([['a', 40]])});
    expect(box(layout, 'a').height).toBe(CARD_HEIGHT);
  });
});

/** A chain of open branches `depth` levels deep, with a colleague at each level. */
function deepTree(depth: number, prefix = '', level = 1): ChartNode[] {
  const key = `${prefix}${level}`;
  const children = level < depth ? deepTree(depth, `${key}/`, level + 1) : [];
  return [p(key, level, children), p(`${key}-peer`, level)];
}

describe('the list layout on narrow screens', () => {
  /** Screen widths less the page's margins, in CSS pixels, at S2's medium and large scales. */
  const widths = [288, 358, 700];
  const scales = [1, 1.25];

  it('fits the width it has at every screen size and scale, without scrolling sideways', () => {
    for (const pixels of widths) {
      for (const scale of scales) {
        const available = pixels / scale;
        for (const depth of [1, 2, 3, 4, 6, 8]) {
          const nodes = deepTree(depth);
          const layout = layoutChart(nodes, 'list', {available});
          const label = `${pixels}px at ${scale}, ${depth} levels`;

          expect(layout.width, label).toBeLessThanOrEqual(available);
          expectSound(nodes, layout);
          for (const node of rows(nodes)) {
            const {width} = box(layout, node.key);
            expect(width, label).toBeLessThanOrEqual(CARD_WIDTH);
            expect(width, label).toBeGreaterThanOrEqual(MIN_CARD_WIDTH);
          }
        }
      }
    }
  });

  it('keeps full-width cards and the full indent when there is room', () => {
    for (const scale of scales) {
      const nodes = deepTree(4);
      const layout = layoutChart(nodes, 'list', {available: 700 / scale});
      expect(layout).toEqual(layoutChart(nodes, 'list'));
    }
  });

  it('narrows cards to the width left at their level, keeping the indent step', () => {
    // 358px at the medium scale: 342 inside the padding.
    const at358 = layoutChart(deepTree(4), 'list', {available: 358});
    expect(['1', '1/2', '1/2/3', '1/2/3/4'].map(key => box(at358, key).width)).toEqual([
      240, 240, 240, 222
    ]);
    expect(box(at358, '1/2/3/4').x).toBe(PADDING + 3 * INDENT);
    expect(at358.width).toBe(358);

    // 288px at the large (touch) scale: 230.4 units, 214.4 inside the padding. Even the top
    // level's cards are narrower than usual.
    const at288 = layoutChart(deepTree(2), 'list', {available: 288 / 1.25});
    expect(box(at288, '1').width).toBe(214);
    expect(box(at288, '1/2').width).toBe(174);
    expect(box(at288, '1/2').x).toBe(PADDING + INDENT);
  });

  it('shrinks the indent step for deep levels, but not below its minimum', () => {
    const available = 288 / 1.25;
    const indentOf = (layout: ChartLayout) => box(layout, '1/2').x - box(layout, '1').x;

    const four = layoutChart(deepTree(4), 'list', {available});
    expect(indentOf(four)).toBeLessThan(INDENT);
    expect(indentOf(four)).toBeGreaterThan(MIN_INDENT);
    expect(box(four, '1/2/3/4').x).toBe(PADDING + 3 * indentOf(four));

    // Past what fits even at the smallest step, cards keep their minimum width and the list
    // scrolls sideways.
    const twelve = layoutChart(deepTree(12), 'list', {available});
    expect(indentOf(twelve)).toBe(MIN_INDENT);
    expect(twelve.width).toBeGreaterThan(available);
  });

  it('leaves the chart layout as wide as it needs, scrolling sideways', () => {
    const nodes = bigTree(4, 4);
    expect(layoutChart(nodes, 'chart', {available: 288})).toEqual(layoutChart(nodes, 'chart'));
  });
});

describe('listFitWidth', () => {
  it('leaves the list unfitted while every card gets its full width and the full indent', () => {
    // Four levels need 8 + 3 × 40 + 240 + 8 = 376.
    const nodes = deepTree(4);
    expect(listFitWidth(nodes, undefined)).toBeUndefined();
    expect(listFitWidth(nodes, 376)).toBeUndefined();
    expect(listFitWidth(nodes, 1200)).toBeUndefined();
    expect(layoutChart(nodes, 'list', {available: 376})).toEqual(layoutChart(nodes, 'list'));
  });

  it('fits it in whole units below that, so a fraction of a pixel changes nothing', () => {
    const nodes = deepTree(4);
    expect(listFitWidth(nodes, 375.9)).toBe(375);
    expect(listFitWidth(nodes, 358)).toBe(358);
    expect(listFitWidth(nodes, 288 / 1.25)).toBe(230);
    expect(listFitWidth(deepTree(1), 256)).toBeUndefined();
    expect(listFitWidth(deepTree(1), 255.5)).toBe(255);
  });
});

describe('initialsShown', () => {
  it('hides the initials on narrow cards and shows them on wide ones', () => {
    expect(initialsShown(CARD_WIDTH, true)).toBe(true);
    expect(initialsShown(CARD_WIDTH, false)).toBe(true);
    expect(initialsShown(MIN_CARD_WIDTH, true)).toBe(false);
    expect(initialsShown(MIN_CARD_WIDTH, false)).toBe(false);
  });

  it('keeps its last choice in between, wider than a scrollbar, so cards never flip-flop', () => {
    expect(AVATAR_SHOW_ABOVE - AVATAR_HIDE_BELOW).toBeGreaterThanOrEqual(20);
    for (const width of [AVATAR_HIDE_BELOW, 205, AVATAR_SHOW_ABOVE]) {
      expect(initialsShown(width, true)).toBe(true);
      expect(initialsShown(width, false)).toBe(false);
    }
    expect(initialsShown(AVATAR_HIDE_BELOW - 1, true)).toBe(false);
    expect(initialsShown(AVATAR_SHOW_ABOVE + 1, false)).toBe(true);
    // Before a card has a box, it keeps what it had.
    expect(initialsShown(undefined, true)).toBe(true);
    expect(initialsShown(undefined, false)).toBe(false);
  });
});
