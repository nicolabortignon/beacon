/**
 * CHANGELOG.md, read for people: the web app's What's new page lists each release with its date,
 * its highlights and all its changes. The file follows Keep a Changelog 1.1.0, as
 * scripts/release.sh keeps it:
 *
 *   ## [0.0.3] - 2026-12-31
 *
 *   Groups, posts in Beacon Markdown and feeds, on web and mobile.
 *
 *   ### Added
 *   - An item, in Beacon Markdown, on one line or wrapped over several.
 *
 * The parser is forgiving: sections may be missing, blank lines may be anywhere, and whatever it
 * can't place (a heading without a date, text between items) is left out rather than shown under
 * the wrong release. Items are flat, one bullet per change: a nested bullet becomes an item of its
 * own, and code blocks aren't supported.
 */

/** A part of a release's notes, such as "Added" or "Fixed". */
export interface ReleaseSection {
  /** As written after `###`; empty for items written before the release's first section. */
  title: string;
  /** Each item's Beacon Markdown, without its bullet, with wrapped lines joined into one. */
  items: string[];
}

/** One released version. */
export interface Release {
  /** X.Y.Z */
  version: string;
  /** The release date, yyyy-mm-dd. */
  date: string;
  /** The first paragraph between the heading and the first section, on one line, or null. */
  summary: string | null;
  sections: ReleaseSection[];
}

// Up to three spaces before a heading, list item or link definition, as CommonMark allows.
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const DATED_RELEASE = /^\[?(\d+\.\d+\.\d+)\]?[ \t]+[-–—][ \t]+(\d{4}-\d{2}-\d{2})(?:\s.*)?$/;
const ITEM = /^ {0,3}[-*+][ \t]+(.*)$/;
const LINK_DEFINITION = /^ {0,3}\[[^\]]+\]:/;
// Spans a clause doesn't end inside, skipped whole: code, a link, bold or italic text. Outside them,
// a colon or full stop ends a clause when a space or the end follows it, unlike those in "v0.0.1",
// "CHANGELOG.md" or "https://".
const CLAUSE_END =
  /(`+)[\s\S]*?\1(?!`)|!?\[[^\]]*\]\([^)]*\)|(\*\*|__)(?=\S)[\s\S]*?\S\2|\*(?=\S)[^*]*?\S\*|(?<end>[.:])(?=\s|$)/g;

/**
 * The released versions in a Keep a Changelog file, newest first. "Unreleased" is left out, and so
 * is any heading that isn't a version with a real date, together with what's under it. A version
 * written twice keeps its first entry.
 */
export function parseChangelog(markdown: string): Release[] {
  const releases: Release[] = [];
  const seen = new Set<string>();
  let release: Release | null = null;
  let section: ReleaseSection | null = null;
  // The summary's lines while they're read; null once its place (before any item or section) is
  // behind us.
  let summary: string[] | null = null;
  // Whether the last item can still take more lines, and whether a blank line came since.
  let inItem = false;
  let afterBlank = false;

  const endSummary = () => {
    if (release && summary && summary.length > 0) release.summary = summary.join(' ');
    summary = null;
  };
  const appendToItem = (text: string) => {
    const items = section!.items;
    items[items.length - 1] += ` ${text}`;
  };

  for (const rawLine of markdown.split(/\r\n|\r|\n/)) {
    const line = rawLine.trimEnd();
    const heading = HEADING.exec(line);
    if (heading) {
      endSummary();
      inItem = false;
      const level = heading[1]!.length;
      const text = heading[2] ?? '';
      if (level <= 2) {
        release = null;
        section = null;
        const dated = level === 2 ? DATED_RELEASE.exec(text) : null;
        if (dated && isCalendarDate(dated[2]!) && !seen.has(dated[1]!)) {
          seen.add(dated[1]!);
          release = { version: dated[1]!, date: dated[2]!, summary: null, sections: [] };
          releases.push(release);
          summary = [];
        }
      } else if (release && level === 3) {
        section = { title: text, items: [] };
        release.sections.push(section);
      }
      continue;
    }
    if (!release || LINK_DEFINITION.test(line)) continue;

    if (line === '') {
      afterBlank = true;
      if (summary && summary.length > 0) endSummary();
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      endSummary();
      if (!section) {
        section = { title: '', items: [] };
        release.sections.push(section);
      }
      section.items.push(item[1]!.trim());
      inItem = true;
    } else if (inItem && (/^\s/.test(line) || !afterBlank)) {
      // An indented line continues the item, and so does an unindented one right after it.
      appendToItem(line.trim());
    } else if (summary) {
      summary.push(line.trim());
    } else {
      inItem = false;
    }
    afterBlank = false;
  }
  // A summary on the file's last line, with no line break after it.
  endSummary();

  return releases.sort((a, b) => compareVersions(b.version, a.version));
}

/**
 * A release in a few words: its summary when it has one, otherwise the first clause of each thing
 * it added, up to the first colon or full stop ("Groups: open groups…" gives "Groups").
 */
export function highlights(release: Release): string[] {
  if (release.summary) return [release.summary];
  const added = release.sections.find((section) => section.title.toLowerCase() === 'added');
  return (added?.items ?? []).map(firstClause).filter((clause) => clause !== '');
}

function firstClause(text: string): string {
  for (const match of text.matchAll(CLAUSE_END)) {
    if (match.groups?.end) return text.slice(0, match.index).trim();
  }
  return text.trim();
}

/** Whether yyyy-mm-dd names a day that exists. */
function isCalendarDate(text: string): boolean {
  const [year, month, day] = text.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function compareVersions(a: string, b: string): number {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  return x[0]! - y[0]! || x[1]! - y[1]! || x[2]! - y[2]!;
}
