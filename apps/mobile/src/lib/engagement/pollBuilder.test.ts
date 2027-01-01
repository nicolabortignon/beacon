import { describe, expect, it } from 'vitest';
import { DAY_MS, MINUTE_MS } from '../time';
import {
  CLOSING_CHOICES,
  checkPoll,
  closingLabel,
  defaultCustomClosing,
  newPollDraft,
  pollDraftHasContent,
  pollDraftReducer,
  pollInput,
  pollToSend,
  type PollDraft,
  type PollDraftAction,
} from './pollBuilder';

const NOW = Date.parse('2027-01-01T12:00:00Z');
const run = (draft: PollDraft, ...actions: PollDraftAction[]) => actions.reduce(pollDraftReducer, draft);
const withOptions = (...options: string[]) => ({ ...newPollDraft(), options });

describe('editing options', () => {
  it('starts with two empty options, single choice, open until closed', () => {
    expect(newPollDraft()).toEqual({ options: ['', ''], multipleChoice: false, closing: { kind: 'never' } });
  });

  it('adds options up to ten, and removes them down to two', () => {
    const ten = run(newPollDraft(), ...Array.from({ length: 9 }, (): PollDraftAction => ({ type: 'add-option' })));
    expect(ten.options).toHaveLength(10);
    const two = run(withOptions('a', 'b', 'c'), { type: 'remove-option', index: 0 }, { type: 'remove-option', index: 0 });
    expect(two.options).toEqual(['b', 'c']);
  });

  it('keeps an option on one line', () => {
    expect(run(newPollDraft(), { type: 'set-option', index: 1, text: 'Tea\nor\u0000coffee' }).options).toEqual(['', 'Tea or coffee']);
  });

  it('sets multiple answers and the closing', () => {
    const draft = run(newPollDraft(), { type: 'set-multiple', multipleChoice: true }, { type: 'set-closing', closing: { kind: 'after', days: 3 } });
    expect(draft).toMatchObject({ multipleChoice: true, closing: { kind: 'after', days: 3 } });
  });

  it('counts a draft with anything typed in it as content worth keeping', () => {
    expect(pollDraftHasContent(newPollDraft())).toBe(false);
    expect(pollDraftHasContent(withOptions('', ' Tea '))).toBe(true);
  });
});

describe('checking', () => {
  it('is incomplete, without blaming any option, until every option has text', () => {
    expect(checkPoll(newPollDraft(), NOW)).toEqual({ valid: false, optionProblems: [null, null], closingProblem: null, hint: 'Give every option some text, or remove the empty ones.' });
    expect(checkPoll(withOptions('Tea', 'Coffee'), NOW)).toEqual({ valid: true, optionProblems: [null, null], closingProblem: null, hint: null });
  });

  it('refuses options over 100 characters, counting characters as people see them', () => {
    expect(checkPoll(withOptions('Tea', '👍'.repeat(100)), NOW).valid).toBe(true);
    const long = checkPoll(withOptions('Tea', 'a'.repeat(101)), NOW);
    expect(long).toMatchObject({ valid: false, optionProblems: [null, 'Options can be up to 100 characters.'] });
  });

  it('refuses the same option twice, ignoring case and spacing', () => {
    const check = checkPoll(withOptions('Tea', 'Coffee', '  tea '), NOW);
    expect(check).toMatchObject({ valid: false, optionProblems: [null, null, 'This is the same as option 1.'] });
  });

  it('treats composed and decomposed accents as the same option', () => {
    expect(checkPoll(withOptions('Caf\u00e9', 'Cafe\u0301'), NOW).optionProblems).toEqual([null, 'This is the same as option 1.']);
  });

  it('refuses a closing time less than 5 minutes or more than 90 days away', () => {
    const at = (time: number) => ({ ...withOptions('Tea', 'Coffee'), closing: { kind: 'at' as const, time } });
    expect(checkPoll(at(NOW + 4 * MINUTE_MS), NOW)).toMatchObject({ valid: false, closingProblem: 'Choose a time at least 5 minutes from now.' });
    expect(checkPoll(at(NOW + 91 * DAY_MS), NOW)).toMatchObject({ valid: false, closingProblem: 'Polls can stay open for up to 90 days.' });
    expect(checkPoll(at(NOW + 90 * DAY_MS), NOW).valid).toBe(true);
    expect(checkPoll(at(NOW + 5 * MINUTE_MS), NOW).valid).toBe(true);
  });
});

describe('sending', () => {
  it('sends trimmed options, the setting and no closing time', () => {
    expect(pollInput(withOptions(' Tea ', 'Coffee'), NOW)).toEqual({ options: ['Tea', 'Coffee'], multipleChoice: false, closesAt: null });
  });

  it('works the closing time out when sending', () => {
    const draft = { ...withOptions('Tea', 'Coffee'), multipleChoice: true, closing: { kind: 'after' as const, days: 7 as const } };
    expect(pollInput(draft, NOW)).toEqual({ options: ['Tea', 'Coffee'], multipleChoice: true, closesAt: '2027-01-08T12:00:00.000Z' });
    expect(pollInput({ ...draft, closing: { kind: 'at', time: NOW + 90 * MINUTE_MS } }, NOW).closesAt).toBe('2027-01-01T13:30:00.000Z');
  });
});

describe('closing choices', () => {
  it('offers Never, 1 day, 3 days and 1 week', () => {
    expect(CLOSING_CHOICES.map((closing) => closingLabel(closing))).toEqual(['Never', 'In 1 day', 'In 3 days', 'In 1 week']);
  });

  it('names a chosen date and time as people read it', () => {
    const time = new Date(2027, 0, 3, 14, 5).getTime();
    expect(closingLabel({ kind: 'at', time })).toBe('On 3 Jan 2027 at 14:05');
  });

  it('suggests tomorrow at the next full hour for a date and time', () => {
    const now = new Date(2027, 0, 1, 9, 20).getTime();
    expect(defaultCustomClosing(now)).toBe(new Date(2027, 0, 2, 10, 0).getTime());
  });
});

describe('pollToSend', () => {
  const draft = { ...withOptions('Tea', 'Coffee'), closing: { kind: 'after' as const, days: 1 as const } };

  it('works the poll out from the builder for a first try', () => {
    expect(pollToSend(draft, null, NOW)).toEqual({ draft, input: pollInput(draft, NOW) });
  });

  it('sends exactly the earlier try’s poll again while the builder is unchanged, so a retry is the same post', () => {
    const earlier = pollToSend(draft, null, NOW);
    expect(pollToSend({ ...draft, options: ['Tea', 'Coffee'] }, earlier, NOW + 60_000)).toBe(earlier);
  });

  it('works it out again once the builder has changed', () => {
    const earlier = pollToSend(draft, null, NOW);
    const changed = { ...draft, multipleChoice: true };
    expect(pollToSend(changed, earlier, NOW + 60_000)).toEqual({ draft: changed, input: pollInput(changed, NOW + 60_000) });
  });
});
