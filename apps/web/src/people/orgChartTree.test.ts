import type {OrgChartPage, OrgChartPerson} from '@beacon/core';
import {describe, expect, it} from 'vitest';
import {
  buildChart,
  type ChartNode,
  chainKeys,
  expandedManagers,
  type LevelState,
  levelFromPages,
  personIdOf,
  siblingKey,
  tailKey
} from './orgChartTree';

function person(id: string, reportCount = 0): OrgChartPerson {
  return {id, displayName: `Person ${id}`, jobTitle: 'Analyst', department: 'Finance', reportCount};
}

const ready = (people: OrgChartPerson[], nextCursor: string | null = null): LevelState => ({
  people,
  nextCursor,
  status: 'ready'
});

/** Each node as `key (kind)`, indented by level, for readable expectations. */
function outline(nodes: ChartNode[]): string[] {
  return nodes.flatMap(node => [
    `${'  '.repeat(node.level - 1)}${node.key}${node.kind === 'person' ? '' : ` (${node.kind})`}`,
    ...(node.kind === 'person' ? outline(node.children) : [])
  ]);
}

describe('buildChart', () => {
  it('shows a loading row until the top arrives', () => {
    expect(outline(buildChart({levelOf: () => undefined, expanded: new Set()}))).toEqual([
      '~tail (loading)'
    ]);
  });

  it('lists the top, collapsed, with the people as the rows', () => {
    const chart = buildChart({
      levelOf: manager => (manager === null ? ready([person('a', 2), person('b')]) : undefined),
      expanded: new Set()
    });

    expect(outline(chart)).toEqual(['a', 'b']);
    expect(chart[0]).toMatchObject({kind: 'person', level: 1, expanded: false, children: []});
    expect(chart[0]?.kind === 'person' && chart[0].person.reportCount).toBe(2);
  });

  it('opens expanded branches, keyed by their path from the top', () => {
    const levels: Record<string, LevelState> = {
      top: ready([person('a', 2), person('b', 1)]),
      a: ready([person('c', 1), person('d')]),
      c: ready([person('e')]),
      b: ready([person('f')])
    };
    const chart = buildChart({
      levelOf: manager => levels[manager ?? 'top'],
      expanded: new Set(['a', 'a/c'])
    });

    expect(outline(chart)).toEqual(['a', '  a/c', '    a/c/e', '  a/d', 'b']);
    expect(chart[0]).toMatchObject({expanded: true});
    expect(chart[1]).toMatchObject({expanded: false, children: []});
  });

  it('never opens someone without reports, whatever the expanded keys say', () => {
    const chart = buildChart({
      levelOf: manager => (manager === null ? ready([person('a')]) : ready([person('x')])),
      expanded: new Set(['a'])
    });

    expect(outline(chart)).toEqual(['a']);
    expect(chart[0]).toMatchObject({expanded: false});
  });

  it('shows a loading or error row in a branch still loading or that failed', () => {
    const levels: Record<string, LevelState | undefined> = {
      top: ready([person('a', 3), person('b', 1)]),
      a: {people: [], nextCursor: null, status: 'loading'},
      b: {people: [], nextCursor: null, status: 'error'}
    };
    const chart = buildChart({
      levelOf: manager => levels[manager ?? 'top'],
      expanded: new Set(['a', 'b'])
    });

    expect(outline(chart)).toEqual(['a', '  a/~tail (loading)', 'b', '  b/~tail (error)']);
    const [a, b] = chart;
    expect(a?.kind === 'person' && a.children[0]).toMatchObject({managerId: 'a', level: 2});
    expect(b?.kind === 'person' && b.children[0]).toMatchObject({managerId: 'b', level: 2});
  });

  it('ends a level that has more with "Show more", saying how many more when it knows', () => {
    const levels: Record<string, LevelState> = {
      top: ready([person('a', 5)], 'top-2'),
      a: ready([person('b'), person('c')], 'a-2')
    };
    const chart = buildChart({levelOf: manager => levels[manager ?? 'top'], expanded: new Set(['a'])});

    expect(outline(chart)).toEqual(['a', '  a/b', '  a/c', '  a/~tail (more)', '~tail (more)']);
    const a = chart[0];
    expect(a?.kind === 'person' && a.children[2]).toEqual({
      kind: 'more',
      key: 'a/~tail',
      level: 2,
      managerId: 'a',
      cursor: 'a-2',
      remaining: 3
    });
    expect(chart[1]).toEqual({
      kind: 'more',
      key: '~tail',
      level: 1,
      managerId: null,
      cursor: 'top-2',
      remaining: null
    });
  });

  it('adds the person a chain starts from at the top when the top has not listed them', () => {
    const top = ready([person('a', 1)], 'top-2');
    const levelOf = (manager: string | null) => (manager === null ? top : undefined);

    expect(outline(buildChart({levelOf, expanded: new Set(), extraRoot: person('z')}))).toEqual([
      'a',
      'z',
      '~tail (more)'
    ]);
    expect(outline(buildChart({levelOf, expanded: new Set(), extraRoot: person('a', 1)}))).toEqual(
      ['a', '~tail (more)']
    );
  });

  it('keeps keys apart in a reporting loop, one level per opening', () => {
    const levels: Record<string, LevelState> = {
      top: ready([person('a', 1)]),
      a: ready([person('b', 1)]),
      b: ready([person('a', 1)])
    };
    const chart = buildChart({
      levelOf: manager => levels[manager ?? 'top'],
      expanded: new Set(['a', 'a/b'])
    });

    expect(outline(chart)).toEqual(['a', '  a/b', '    a/b/a']);
  });
});

describe('levelFromPages', () => {
  const page = (ids: string[], nextCursor: string | null = null): OrgChartPage => ({
    items: ids.map(id => person(id)),
    nextCursor
  });

  it('joins pages in order, skipping people a shifted page repeats', () => {
    expect(
      levelFromPages([
        {status: 'success', data: page(['a', 'b'], 'p2')},
        {status: 'success', data: page(['b', 'c'], 'p3')}
      ])
    ).toEqual({people: [person('a'), person('b'), person('c')], nextCursor: 'p3', status: 'ready'});
  });

  it('is loading while a page is on its way, with the people so far', () => {
    expect(
      levelFromPages([{status: 'success', data: page(['a'], 'p2')}, {status: 'pending'}])
    ).toEqual({people: [person('a')], nextCursor: null, status: 'loading'});
    expect(levelFromPages([{status: 'pending'}])).toEqual({
      people: [],
      nextCursor: null,
      status: 'loading'
    });
  });

  it('is an error when a page failed', () => {
    expect(
      levelFromPages([{status: 'success', data: page(['a'], 'p2')}, {status: 'error'}])
    ).toEqual({people: [person('a')], nextCursor: null, status: 'error'});
  });
});

describe('keys', () => {
  it('ends every level with one tail row, whose colleagues share its parent', () => {
    expect(tailKey(null)).toBe('~tail');
    expect(tailKey('a/b')).toBe('a/b/~tail');
    expect(siblingKey('a/b/~tail', 'c')).toBe('a/b/c');
    expect(siblingKey('~tail', 'c')).toBe('c');
  });

  it('opens every step of a chain, down to the person', () => {
    expect(chainKeys([person('a'), person('b'), person('c')])).toEqual(['a', 'a/b', 'a/b/c']);
    expect(chainKeys([])).toEqual([]);
  });

  it('finds the person a key ends with, and whose reports the expanded keys need', () => {
    expect(personIdOf('a/b/c')).toBe('c');
    expect(personIdOf('a')).toBe('a');
    expect(expandedManagers(['a', 'a/b', 'x/b', 'a/b/c'])).toEqual(['a', 'b', 'c']);
  });
});
