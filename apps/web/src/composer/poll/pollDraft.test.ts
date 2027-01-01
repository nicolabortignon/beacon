import {describe, expect, it} from 'vitest';
import {
  addOption,
  draftFromUnsentPoll,
  isSameUnsentPoll,
  isUnsentPoll,
  newPollDraft,
  type PollDraft,
  pollDraftErrors,
  pollInputAt,
  removeOption,
  toPollInput,
  toUnsentPoll
} from './pollDraft';

const NOW = Date.UTC(2027, 0, 1, 12, 0, 0);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

function draft(options: string[], fields: Partial<PollDraft> = {}): PollDraft {
  const base = newPollDraft();
  return {
    ...base,
    options: options.map((text, index) => ({key: `o${index}`, text})),
    ...fields
  };
}

describe('poll drafts', () => {
  it('start with two empty options, single choice, never closing', () => {
    const fresh = newPollDraft();

    expect(fresh.options.map(option => option.text)).toEqual(['', '']);
    expect(new Set(fresh.options.map(option => option.key)).size).toBe(2);
    expect(fresh.multipleChoice).toBe(false);
    expect(fresh.closing).toBe('never');
  });

  it('add options up to ten, and remove any past the first two', () => {
    let current = newPollDraft();
    for (let count = 2; count < 12; count++) current = addOption(current);

    expect(current.options).toHaveLength(10);
    const third = current.options[2]!.key;
    expect(removeOption(current, third).options.map(option => option.key)).not.toContain(third);
    expect(removeOption(newPollDraft(), newPollDraft().options[0]!.key).options).toHaveLength(2);
  });

  it('accepts two distinct options', () => {
    expect(pollDraftErrors(draft(['Park', 'Rooftop']), NOW)).toBeNull();
  });

  it('asks for every option to be written, or removed', () => {
    expect(pollDraftErrors(draft(['Park', '  ', '']), NOW)?.options).toEqual([
      null,
      'Write an option.',
      'Write an option, or remove it.'
    ]);
  });

  it('keeps each option to one line of plain text, as the server does', () => {
    const outOfPlace = [
      '\t',
      '\u0007',
      '\u2028',
      '\u2029',
      ...['\u202a', '\u202b', '\u202c', '\u202d', '\u202e'],
      ...['\u2066', '\u2067', '\u2068', '\u2069']
    ];
    for (const character of outOfPlace) {
      expect(pollDraftErrors(draft([`A${character}B`, 'Fine']), NOW)?.options).toEqual([
        'Keep each option on one line, without control characters.',
        null
      ]);
    }
    // Trimmed away at either end, as the server trims.
    expect(pollDraftErrors(draft(['\u2028A\u2029', 'Fine']), NOW)).toBeNull();
  });

  it('wants something visible in each option, as the server does', () => {
    for (const invisible of ['\u200b', '\u0301', '\u2800', '\ufe0f\u200d']) {
      expect(pollDraftErrors(draft([invisible, 'Fine']), NOW)?.options).toEqual([
        'Write something for each option.',
        null
      ]);
    }
  });

  it('keeps options to 100 characters, counted as the server counts them', () => {
    expect(pollDraftErrors(draft(['😀'.repeat(100), 'b']), NOW)).toBeNull();
    expect(pollDraftErrors(draft(['😀'.repeat(101), 'b']), NOW)?.options[0]).toBe(
      'Options can be up to 100 characters; this one has 101.'
    );
  });

  it('wants every option different, whatever the case or spacing', () => {
    expect(pollDraftErrors(draft(['Park', ' park ', 'Rooftop', 'PARK']), NOW)?.options).toEqual([
      null,
      'This is the same as option 1.',
      null,
      'This is the same as option 1.'
    ]);
    // The same letters composed differently are the same option.
    expect(
      pollDraftErrors(draft(['Caf\u00e9', 'Cafe\u0301']), NOW)?.options[1]
    ).toBe('This is the same as option 1.');
  });

  it('wants a closing time between 5 minutes and 90 days away', () => {
    const at = (offset: number) => new Date(NOW + offset).toISOString();
    const custom = (closesAt: string | null) => draft(['a', 'b'], {closing: 'custom', closesAt});

    expect(pollDraftErrors(custom(null), NOW)?.closesAt).toBe('Choose when the poll closes.');
    expect(pollDraftErrors(custom(at(4 * MINUTE)), NOW)?.closesAt).toBe(
      'Choose a time at least 5 minutes from now.'
    );
    expect(pollDraftErrors(custom(at(90 * DAY + MINUTE)), NOW)?.closesAt).toBe(
      'Choose a time within 90 days.'
    );
    expect(pollDraftErrors(custom(at(5 * MINUTE)), NOW)).toBeNull();
    expect(pollDraftErrors(custom(at(90 * DAY)), NOW)).toBeNull();
  });

  it('are kept with an unsent post as chosen, a preset counting from each send', () => {
    const kept = toUnsentPoll(draft([' Park ', 'Rooftop'], {closing: '1d'}));

    expect(kept).toEqual({
      options: ['Park', 'Rooftop'],
      multipleChoice: false,
      closing: '1d',
      closesAt: null
    });
    expect(pollInputAt(kept, NOW).closesAt).toBe(new Date(NOW + DAY).toISOString());
    expect(pollInputAt(kept, NOW + 60 * MINUTE).closesAt).toBe(
      new Date(NOW + 60 * MINUTE + DAY).toISOString()
    );
    // A chosen date and time stays as it is.
    const chosen = new Date(NOW + 2 * DAY).toISOString();
    const custom = toUnsentPoll(draft(['a', 'b'], {closing: 'custom', closesAt: chosen}));
    expect(pollInputAt(custom, NOW + DAY).closesAt).toBe(chosen);
  });

  it('go back into the composer as they were kept', () => {
    const kept = toUnsentPoll(draft(['Park', 'Rooftop', 'Office'], {multipleChoice: true, closing: '3d'}));
    const restored = draftFromUnsentPoll(kept);

    expect(restored.options.map(option => option.text)).toEqual(['Park', 'Rooftop', 'Office']);
    expect(new Set(restored.options.map(option => option.key)).size).toBe(3);
    expect(toUnsentPoll(restored)).toEqual(kept);
    expect(isSameUnsentPoll(kept, toUnsentPoll(restored))).toBe(true);
    expect(isSameUnsentPoll(kept, {...kept, closing: '1w'})).toBe(false);
    expect(isSameUnsentPoll(kept, null)).toBe(false);
  });

  it('are read back from storage only as kept', () => {
    expect(isUnsentPoll(toUnsentPoll(draft(['a', 'b'])))).toBe(true);
    expect(isUnsentPoll({options: ['a', 'b'], multipleChoice: false, closesAt: null})).toBe(false);
    expect(isUnsentPoll({options: ['a', 2], multipleChoice: false, closing: 'never', closesAt: null})).toBe(
      false
    );
    expect(isUnsentPoll({options: ['a'], multipleChoice: false, closing: 'soon', closesAt: null})).toBe(
      false
    );
  });

  it('turns into the poll a new post sends', () => {
    expect(toPollInput(draft([' Park\u2029', 'Rooftop']), NOW)).toEqual({
      options: ['Park', 'Rooftop'],
      multipleChoice: false,
      closesAt: null
    });
    expect(toPollInput(draft(['a', 'b'], {multipleChoice: true, closing: '1d'}), NOW)).toEqual({
      options: ['a', 'b'],
      multipleChoice: true,
      closesAt: new Date(NOW + DAY).toISOString()
    });
    expect(toPollInput(draft(['a', 'b'], {closing: '3d'}), NOW).closesAt).toBe(
      new Date(NOW + 3 * DAY).toISOString()
    );
    expect(toPollInput(draft(['a', 'b'], {closing: '1w'}), NOW).closesAt).toBe(
      new Date(NOW + 7 * DAY).toISOString()
    );
    const chosen = new Date(NOW + 2 * DAY).toISOString();
    expect(toPollInput(draft(['a', 'b'], {closing: 'custom', closesAt: chosen}), NOW).closesAt).toBe(
      chosen
    );
  });
});
