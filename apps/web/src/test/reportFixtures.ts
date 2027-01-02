import type {Report} from '@beacon/core';

// Reporting (Eltanin, part 2): the reporter's own reports, as the server answers them.

/** Report IDs grow with `n`, as UUIDv7s grow with time. */
export function reportId(n: number): string {
  return `0190a5d8-0000-7000-e000-${String(n).padStart(12, '0')}`;
}

/** An open report about a post, for spam and without a note, unless `fields` say otherwise. */
export function reportFixture(n: number, fields: Partial<Report> = {}): Report {
  return {
    id: reportId(n),
    contentKind: 'post',
    reason: 'spam',
    note: null,
    createdAt: new Date(Date.UTC(2027, 0, 2, 9, n)).toISOString(),
    status: 'open',
    ...fields
  };
}
