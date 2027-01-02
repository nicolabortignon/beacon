import type {OrgChartPage, OrgChartPerson} from '@beacon/core';
import {describe, expect, it} from 'vitest';
import {
  buildChart,
  type ChartNode,
  chainExtras,
  chainKeys,
  chainLevelsReady,
  expandedManagers,
  type LevelState,
  levelFromPages,
  personIdOf,
  siblingKey,
  tailKey
} from './orgChartTree';

function person(id: string, reportCount = 0): OrgChartPerson {
  return {
    id,
    displayName: `Person ${id}`,
    jobTitle: 'Analyst',
    department: 'Finance',
    photo: null,
    reportCount
  };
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
      shown: 2,
      total: 5
    });
    expect(chart[1]).toEqual({
      kind: 'more',
      key: '~tail',
      level: 1,
      managerId: null,
      cursor: 'top-2',
      shown: 1,
      total: null
    });
  });

  it('adds the person a chain starts from at the top when the top has not listed them', () => {
    const top = ready([person('a', 1)], 'top-2');
    const levelOf = (manager: string | null) => (manager === null ? top : undefined);
    const build = (chain: OrgChartPerson[]) =>
      buildChart({levelOf, expanded: new Set(), extras: chainExtras(chain)});

    expect(outline(build([person('z')]))).toEqual(['a', 'z', '~tail (more)']);
    expect(build([person('z')]).at(-1)).toMatchObject({shown: 2});
    expect(outline(build([person('a', 1)]))).toEqual(['a', '~tail (more)']);
  });

  it('places everyone on a chain in their level, however far down its pages they are', () => {
    // Nobody on the chain is on the first page of their level: Vera is past the first page of
    // Zara's 150 reports, and Yuri past the first page of Vera's 150.
    const zara = person('zara', 150);
    const vera = person('vera', 150);
    const yuri = person('yuri');
    const levels: Record<string, LevelState> = {
      top: ready([zara]),
      zara: ready([person('r0'), person('r1'), person('r2')], 'zara-2'),
      vera: ready([person('t0'), person('t1'), person('t2')], 'vera-2')
    };
    const chain = [zara, vera, yuri];

    const chart = buildChart({
      levelOf: manager => levels[manager ?? 'top'],
      expanded: new Set(chainKeys(chain)),
      extras: chainExtras(chain)
    });

    expect(outline(chart)).toEqual([
      'zara',
      '  zara/r0',
      '  zara/r1',
      '  zara/r2',
      '  zara/vera',
      '    zara/vera/t0',
      '    zara/vera/t1',
      '    zara/vera/t2',
      '    zara/vera/yuri',
      '    zara/vera/~tail (more)',
      '  zara/~tail (more)'
    ]);
    // The tail counts the extra row among those shown: 146 of Vera's 150 are still to come.
    const veraRow = chart[0]?.kind === 'person' ? chart[0].children[3] : undefined;
    expect(veraRow?.kind === 'person' && veraRow.children.at(-1)).toMatchObject({
      kind: 'more',
      shown: 4,
      total: 150
    });
  });

  it('shows someone from a chain once, in their place, when their page arrives', () => {
    const zara = person('zara', 5);
    const vera = person('vera');
    const levelOf = (manager: string | null) =>
      manager === null ? ready([zara]) : ready([person('a'), vera, person('z')], 'next');

    const chart = buildChart({
      levelOf,
      expanded: new Set(['zara']),
      extras: chainExtras([zara, vera])
    });

    expect(outline(chart)).toEqual([
      'zara',
      '  zara/a',
      '  zara/vera',
      '  zara/z',
      '  zara/~tail (more)'
    ]);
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

  it('keys every step of a chain, down to the person', () => {
    expect(chainKeys([person('a'), person('b'), person('c')])).toEqual(['a', 'a/b', 'a/b/c']);
    expect(chainKeys([])).toEqual([]);
  });

  it('puts each person on a chain in the level of the one above them', () => {
    const [a, b, c] = [person('a', 1), person('b', 1), person('c')];
    expect(chainExtras([a, b, c])).toEqual(
      new Map([
        [null, a],
        ['a', b],
        ['b', c]
      ])
    );
    expect(chainExtras([])).toEqual(new Map());
  });

  it('finds the person a key ends with', () => {
    expect(personIdOf('a/b/c')).toBe('c');
    expect(personIdOf('a')).toBe('a');
  });

  it('asks for the reports of open branches in view only, each manager once', () => {
    expect(expandedManagers(['a', 'a/b', 'x/b', 'a/b/c'])).toEqual(['a', 'b', 'c']);
    // Under a closed branch, open ones are out of view: nothing loads for them.
    expect(expandedManagers(['a/b', 'a/b/c', 'd'])).toEqual(['d']);
    expect(expandedManagers([])).toEqual([]);
  });
});

describe('chainLevelsReady', () => {
  const chain = [person('a', 1), person('b', 1), person('c')];
  const levels: Record<string, LevelState> = {
    top: ready([person('a', 1)]),
    a: ready([person('b', 1)]),
    b: ready([person('c')])
  };
  const levelOf = (manager: string | null) => levels[manager ?? 'top'];

  it('is true once the top and every level down to the person have arrived and are open', () => {
    expect(chainLevelsReady(chain, levelOf, new Set(['a', 'a/b']))).toBe(true);
    // The person's own reports don't matter.
    expect(chainLevelsReady(chain, levelOf, new Set(['a', 'a/b', 'a/b/c']))).toBe(true);
  });

  it('is false while a level is loading or failed, or when a branch on the way is closed', () => {
    const empty = (status: 'loading' | 'error'): LevelState => ({
      people: [],
      nextCursor: null,
      status
    });
    const loading = (manager: string | null) =>
      manager === 'b' ? empty('loading') : levelOf(manager);
    const failed = (manager: string | null) =>
      manager === null ? empty('error') : levelOf(manager);
    expect(chainLevelsReady(chain, loading, new Set(['a', 'a/b']))).toBe(false);
    expect(chainLevelsReady(chain, failed, new Set(['a', 'a/b']))).toBe(false);
    expect(chainLevelsReady(chain, levelOf, new Set(['a/b']))).toBe(false);
    expect(chainLevelsReady(chain, () => undefined, new Set(['a', 'a/b']))).toBe(false);
  });
});
