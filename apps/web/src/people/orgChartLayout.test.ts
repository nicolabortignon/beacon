import type {OrgChartPerson} from '@beacon/core';
import {describe, expect, it} from 'vitest';
import {
  type Box,
  CARD_HEIGHT,
  CARD_WIDTH,
  type ChartLayout,
  INDENT,
  layoutChart,
  type LayoutMode,
  PADDING,
  ROW_HEIGHT
} from './orgChartLayout';
import type {ChartNode, PersonNode} from './orgChartTree';

function person(id: string): OrgChartPerson {
  return {id, displayName: id, jobTitle: null, department: null, reportCount: 0};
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
      {kind: 'more', key: '~more', level: 1, managerId: null, cursor: 'c', remaining: null}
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
});
