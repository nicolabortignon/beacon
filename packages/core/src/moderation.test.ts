import { describe, expect, it } from 'vitest';
import contract from '../../../contracts/openapi.json?raw';
import {
  MODERATION_LIMITS,
  REPORT_REASONS,
  REPORT_REASON_LABELS,
  REPORT_REASON_OPTIONS,
  canReport,
  checkReportNote,
  reportPath,
} from './moderation';

const schemas = JSON.parse(contract).components.schemas;

describe('report reasons', () => {
  it('lists the contract’s reasons, in the order clients show them', () => {
    expect(REPORT_REASONS).toEqual(schemas.ReportReason.enum);
    expect(REPORT_REASONS).toEqual([
      'spam',
      'harassment',
      'hate',
      'violence',
      'misinformation',
      'other',
    ]);
  });

  it('words each reason in sentence case, with a line under it for radio groups', () => {
    expect(Object.values(REPORT_REASON_LABELS)).toEqual([
      'Spam',
      'Harassment or bullying',
      'Hate',
      'Violence or threats',
      'Misinformation',
      'Something else',
    ]);
    expect(REPORT_REASON_OPTIONS.map((option) => option.value)).toEqual(REPORT_REASONS);
    for (const option of REPORT_REASON_OPTIONS) {
      expect(option.label).toBe(REPORT_REASON_LABELS[option.value]);
      expect(option.description).toMatch(/^[A-Z].*[^.]$/);
    }
  });
});

describe('reportPath', () => {
  it('sends each kind of content to its own endpoint', () => {
    expect(reportPath({ kind: 'post', id: 'p-1' })).toBe('/posts/p-1/report');
    expect(reportPath({ kind: 'comment', id: 'c-1' })).toBe('/comments/c-1/report');
    expect(reportPath({ kind: 'message', conversationId: 'v-1', id: 'm-1' })).toBe(
      '/conversations/v-1/messages/m-1/report',
    );
  });

  it('names paths the contract has', () => {
    for (const path of [
      '/api/v1/posts/{id}/report',
      '/api/v1/comments/{id}/report',
      '/api/v1/conversations/{id}/messages/{messageId}/report',
    ]) {
      expect(JSON.parse(contract).paths[path]?.post).toBeDefined();
    }
  });

  it('keeps IDs inside their path segment', () => {
    expect(reportPath({ kind: 'post', id: '../admin' })).toBe('/posts/..%2Fadmin/report');
  });
});

describe('canReport', () => {
  it('offers reporting on what others wrote, not on your own', () => {
    expect(canReport({ authorId: 'u-ana' }, 'u-ben')).toBe(true);
    expect(canReport({ authorId: 'u-ben' }, 'u-ben')).toBe(false);
  });

  it('offers nothing on a removed chat message', () => {
    expect(canReport({ authorId: 'u-ana', removedByModerator: true }, 'u-ben')).toBe(false);
    expect(canReport({ authorId: 'u-ana', deletedAt: '2027-01-01T09:00:00Z' }, 'u-ben')).toBe(false);
    expect(canReport({ authorId: 'u-ana', deletedAt: null, removedByModerator: false }, 'u-ben')).toBe(
      true,
    );
  });
});

describe('checkReportNote', () => {
  it('trims notes, and a blank note is none', () => {
    expect(checkReportNote('  It links to a scam.\r\nTwice.  ')).toEqual({
      ok: true,
      note: 'It links to a scam.\nTwice.',
    });
    expect(checkReportNote('   ')).toEqual({ ok: true, note: null });
  });

  it('counts characters, not UTF-16 units, up to the limit', () => {
    expect(checkReportNote('😀'.repeat(MODERATION_LIMITS.noteMaxLength))).toEqual({
      ok: true,
      note: '😀'.repeat(500),
    });
    expect(checkReportNote('x'.repeat(501))).toEqual({
      ok: false,
      message: 'Use at most 500 characters.',
    });
  });

  it('refuses control characters other than line breaks and tabs', () => {
    expect(checkReportNote('a\u0007b')).toEqual({ ok: false, message: 'Remove control characters.' });
    expect(checkReportNote('a\tb\nc')).toEqual({ ok: true, note: 'a\tb\nc' });
  });

  it('refuses bidi embeddings, overrides and isolates, which can disguise what a note says', () => {
    const refused = { ok: false, message: 'Remove characters that change the direction of text.' };
    for (const note of ['see exe.\u202etxt', 'a\u202ab\u202c', '\u2066isolated\u2069']) {
      expect(checkReportNote(note)).toEqual(refused);
    }
    expect(checkReportNote('שלום \u200f!')).toEqual({ ok: true, note: 'שלום \u200f!' });
  });
});

describe('MODERATION_LIMITS', () => {
  it('agrees with the contract', () => {
    expect(schemas.ModerationOverview.properties.openCases.maximum).toBe(
      MODERATION_LIMITS.maxOpenCasesCount,
    );
  });
});
