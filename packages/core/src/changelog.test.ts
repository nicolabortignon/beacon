import { describe, expect, it } from 'vitest';
import changelog from '../../../CHANGELOG.md?raw';
import { highlights, parseChangelog, type Release } from './changelog';

const SAMPLE = `# Changelog

All notable changes are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

Not out yet.

### Added
- Something still to come.

## [0.2.0] - 2027-02-01

Reactions and polls.

### Added
- Reactions: six of them, on posts and comments.
- Polls. Ask a question, get answers.

### Fixed
- A crash when the feed was empty.

## [0.1.0] - 2027-01-15

### Added
- The first thing.
`;

const release = (fields: Partial<Release>): Release => ({
  version: '1.0.0',
  date: '2027-01-01',
  summary: null,
  sections: [],
  ...fields,
});

describe('parseChangelog', () => {
  it("reads each release's version, date, summary and sections, newest first", () => {
    expect(parseChangelog(SAMPLE)).toEqual([
      {
        version: '0.2.0',
        date: '2027-02-01',
        summary: 'Reactions and polls.',
        sections: [
          {
            title: 'Added',
            items: ['Reactions: six of them, on posts and comments.', 'Polls. Ask a question, get answers.'],
          },
          { title: 'Fixed', items: ['A crash when the feed was empty.'] },
        ],
      },
      {
        version: '0.1.0',
        date: '2027-01-15',
        summary: null,
        sections: [{ title: 'Added', items: ['The first thing.'] }],
      },
    ]);
  });

  it('skips Unreleased, whatever it holds', () => {
    const versions = (text: string) => parseChangelog(text).map((r) => r.version);
    expect(versions(SAMPLE)).not.toContain('Unreleased');
    expect(versions('## [Unreleased]\n\n## [0.1.0] - 2027-01-15\n\n### Added\n- One.\n')).toEqual(['0.1.0']);
    expect(versions('## [Unreleased]\n\nA summary.\n\n### Added\n- Coming.\n')).toEqual([]);
  });

  it("lists releases newest first when the file doesn't, comparing numbers", () => {
    const text = ['## [0.1.0] - 2027-01-01', '## [0.10.0] - 2027-03-01', '## [0.9.1] - 2027-02-01', '## [1.0.0] - 2027-04-01']
      .map((heading) => `${heading}\n\n### Added\n- Something.\n`)
      .join('\n');
    expect(parseChangelog(text).map((r) => r.version)).toEqual(['1.0.0', '0.10.0', '0.9.1', '0.1.0']);
  });

  describe('summary', () => {
    it('is the first paragraph between the heading and the first section, on one line', () => {
      const [first] = parseChangelog(
        '## [0.2.0] - 2027-02-01\n\nReactions, polls\nand photos.\n\nA second paragraph.\n\n### Added\n- Reactions.\n',
      );
      expect(first?.summary).toBe('Reactions, polls and photos.');
    });

    it('is kept when it ends the file, without a final line break', () => {
      expect(parseChangelog('## [0.1.0] - 2027-01-15\n\nA summary.')[0]?.summary).toBe('A summary.');
    });

    it('is null when the release starts with a section or has nothing before it', () => {
      expect(parseChangelog('## [0.2.0] - 2027-02-01\n### Added\n- Reactions.\n')[0]?.summary).toBeNull();
      expect(parseChangelog('## [0.2.0] - 2027-02-01\n')[0]?.summary).toBeNull();
    });

    it('never comes from text inside a section', () => {
      const [first] = parseChangelog('## [0.2.0] - 2027-02-01\n\n### Added\n\nSome words.\n\n- Reactions.\n');
      expect(first).toEqual(release({ version: '0.2.0', date: '2027-02-01', sections: [{ title: 'Added', items: ['Reactions.'] }] }));
    });
  });

  it('tolerates missing sections and extra blank lines', () => {
    const text = [
      '## [0.3.0] - 2027-03-01',
      '',
      '',
      'Only a summary.   ',
      '',
      '',
      '## [0.2.0] - 2027-02-01',
      '',
      '',
      '### Fixed   ',
      '',
      '- One fix.',
      '',
      '',
      '- Another fix.',
      '',
      '## [0.1.0] - 2027-01-15',
      '',
    ].join('\r\n');
    expect(parseChangelog(text)).toEqual([
      release({ version: '0.3.0', date: '2027-03-01', summary: 'Only a summary.' }),
      release({ version: '0.2.0', date: '2027-02-01', sections: [{ title: 'Fixed', items: ['One fix.', 'Another fix.'] }] }),
      release({ version: '0.1.0', date: '2027-01-15' }),
    ]);
  });

  it("joins an item's wrapped lines, and its lazy continuation lines, into one", () => {
    const [first] = parseChangelog(
      '## [0.1.0] - 2027-01-15\n\n### Added\n- Groups: open, closed\n  and secret ones.\n- Posts in\nBeacon Markdown.\n* Feeds.\n',
    );
    expect(first?.sections).toEqual([
      { title: 'Added', items: ['Groups: open, closed and secret ones.', 'Posts in Beacon Markdown.', 'Feeds.'] },
    ]);
  });

  it("ignores headings that aren't dated releases, and everything under them", () => {
    const text = [
      '## [0.3.0]',
      '### Added',
      '- No date.',
      '## [0.2.1] - 2027-02-30',
      '### Added',
      '- No such day.',
      '## Notes',
      '- Not a release.',
      '## [0.2.0] - 2027-02-01',
      '### Added',
      '- Reactions.',
      '## Links',
      '- Not part of 0.2.0.',
    ].join('\n');
    expect(parseChangelog(text)).toEqual([
      release({ version: '0.2.0', date: '2027-02-01', sections: [{ title: 'Added', items: ['Reactions.'] }] }),
    ]);
  });

  it('accepts headings without brackets, with other dashes or with a note after the date', () => {
    const text = '## 0.3.0 - 2027-03-01\n## [0.2.0] – 2027-02-01\n## [0.1.0] - 2027-01-15 [YANKED]\n';
    expect(parseChangelog(text).map(({ version, date }) => [version, date])).toEqual([
      ['0.3.0', '2027-03-01'],
      ['0.2.0', '2027-02-01'],
      ['0.1.0', '2027-01-15'],
    ]);
  });

  it('keeps items written before any section, in a section without a title', () => {
    const [first] = parseChangelog('## [0.1.0] - 2027-01-15\n\nA summary.\n\n- Loose item.\n\n### Fixed\n- A fix.\n');
    expect(first?.summary).toBe('A summary.');
    expect(first?.sections).toEqual([
      { title: '', items: ['Loose item.'] },
      { title: 'Fixed', items: ['A fix.'] },
    ]);
  });

  it('ignores link reference definitions', () => {
    const text = '## [0.1.0] - 2027-01-15\n\n[0.1.0]: https://example.com/compare/v0.0.9...v0.1.0\n';
    expect(parseChangelog(text)).toEqual([release({ version: '0.1.0', date: '2027-01-15' })]);
  });

  it('keeps only the first entry for a version written twice', () => {
    const text = '## [0.1.0] - 2027-01-15\n### Added\n- First.\n## [0.1.0] - 2027-01-16\n### Added\n- Second.\n';
    expect(parseChangelog(text)).toEqual([
      release({ version: '0.1.0', date: '2027-01-15', sections: [{ title: 'Added', items: ['First.'] }] }),
    ]);
  });

  it('finds nothing in text without releases', () => {
    expect(parseChangelog('')).toEqual([]);
    expect(parseChangelog('# Changelog\n\nNothing released yet.\n\n## [Unreleased]\n')).toEqual([]);
  });
});

describe('highlights', () => {
  it('is the summary, when there is one', () => {
    expect(highlights(release({ summary: 'Reactions and polls.', sections: [{ title: 'Added', items: ['Reactions.'] }] }))).toEqual([
      'Reactions and polls.',
    ]);
  });

  it('is otherwise the first clause of each Added item, up to a colon or full stop', () => {
    const [first] = parseChangelog(SAMPLE.replace('Reactions and polls.\n', ''));
    expect(first?.version).toBe('0.2.0');
    expect(highlights(first!)).toEqual(['Reactions', 'Polls']);
  });

  it("doesn't stop at dots or colons inside words, numbers, addresses or code", () => {
    const item = 'Research notes for v0.0.1, `CHANGELOG.md`, `key: value` pairs and https://example.com/a.b. More.';
    expect(highlights(release({ sections: [{ title: 'Added', items: [item, 'All of it'] }] }))).toEqual([
      'Research notes for v0.0.1, `CHANGELOG.md`, `key: value` pairs and https://example.com/a.b',
      'All of it',
    ]);
  });

  it("doesn't cut inside a link or bold or italic text", () => {
    const items = [
      '**Groups**: open, closed and secret.',
      '**Groups: open** and closed.',
      '[Groups: open](https://example.com/a.b) and closed. More.',
      '*Feeds. For all*, at last: more.',
    ];
    expect(highlights(release({ sections: [{ title: 'Added', items }] }))).toEqual([
      '**Groups**',
      '**Groups: open** and closed',
      '[Groups: open](https://example.com/a.b) and closed',
      '*Feeds. For all*, at last',
    ]);
  });

  it('is empty without a summary or anything added', () => {
    expect(highlights(release({ sections: [{ title: 'Fixed', items: ['A fix.'] }] }))).toEqual([]);
    expect(highlights(release({}))).toEqual([]);
  });
});

describe("the repository's CHANGELOG.md", () => {
  const releases = parseChangelog(changelog);

  it('lists a release for every version heading, newest first, with a valid date', () => {
    // Counted apart from the parser: a heading it couldn't read would otherwise just vanish.
    const headings = changelog.match(/^## (?!\[Unreleased\])/gm) ?? [];
    expect(releases).toHaveLength(headings.length);
    expect(releases.length).toBeGreaterThanOrEqual(3);
    for (const { version, date } of releases) {
      expect(version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    const numbers = releases.map((r) => r.version.split('.').map(Number));
    const sorted = [...numbers].sort((a, b) => b[0]! - a[0]! || b[1]! - a[1]! || b[2]! - a[2]!);
    expect(numbers).toEqual(sorted);
    expect(releases.slice(-3).map((r) => r.version)).toEqual(['0.0.3', '0.0.2', '0.0.1']);
  });

  it('reads the summaries and sections of released versions', () => {
    const byVersion = new Map(releases.map((r) => [r.version, r]));
    expect(byVersion.get('0.0.3')).toMatchObject({
      date: '2026-12-31',
      summary: 'Groups, posts in Beacon Markdown and feeds, on web and mobile.',
    });
    expect(byVersion.get('0.0.3')?.sections.map((s) => s.title)).toEqual(['Added', 'Security', 'Fixed']);
    expect(byVersion.get('0.0.2')?.summary).toBe('First-run setup, sign-in, invites, profiles and the people directory.');
    expect(byVersion.get('0.0.1')?.summary).toBe(
      'The walking skeleton: the server, the web shell, the mobile app and NAS deployment.',
    );
    expect(highlights(byVersion.get('0.0.1')!)).toEqual([byVersion.get('0.0.1')!.summary]);
  });

  it('gives each item without its bullet or surrounding spaces', () => {
    for (const { sections } of releases) {
      for (const { items } of sections) {
        // An item may open with bold text ("**Make required…** makes…"), but not with a bullet.
        for (const item of items) expect(item).toMatch(/^(?![-*+]\s)\S(.*\S)?$/);
      }
    }
  });
});
