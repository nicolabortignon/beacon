import { colors, typeRamp } from '@beacon/tokens';
import { describe, expect, it } from 'vitest';
import {
  COMPOSER_MAX_LINES,
  TYPING_INTERVAL_MS,
  canSend,
  charactersLeftText,
  composerInputHeights,
  createTypingSignals,
  createTypingThrottle,
  sendButtonColors,
  textToSend,
  canSave,
  composerDraft,
  editHasChanges,
  replyingToText,
  type ComposerDraft,
} from './chatComposerModel';

const schemes = ['light', 'dark'] as const;

// WCAG 2.x contrast ratio of two `rgb(r, g, b)` colours.
function luminance(rgb: string): number {
  const [r, g, b] = (rgb.match(/\d+/g) ?? []).map((part) => {
    const s = Number(part) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}
function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

describe('canSend', () => {
  it('needs something other than whitespace', () => {
    expect(canSend('', false)).toBe(false);
    expect(canSend('  \n\t ', false)).toBe(false);
    expect(canSend(' Hello ', false)).toBe(true);
  });

  it('never sends while the composer is disabled', () => {
    expect(canSend('Hello', true)).toBe(false);
  });

  it('sends attachments without text', () => {
    expect(canSend('', false, { hasAttachments: true })).toBe(true);
    expect(canSend(' \n', false, { hasAttachments: true })).toBe(true);
    expect(canSend('', true, { hasAttachments: true })).toBe(false);
  });

  it('waits while something must finish first, such as an upload', () => {
    expect(canSend('Hello', false, { isBlocked: true })).toBe(false);
    expect(canSend('', false, { hasAttachments: true, isBlocked: true })).toBe(false);
  });
});

describe('textToSend', () => {
  it('trims the ends and keeps the line breaks inside', () => {
    expect(textToSend('  Hello\n')).toBe('Hello');
    expect(textToSend('First\n\nSecond ')).toBe('First\n\nSecond');
  });

  it('is null when there is only whitespace', () => {
    expect(textToSend(' \n ')).toBeNull();
  });

  it('is empty when there is only whitespace and attachments go without text', () => {
    expect(textToSend(' \n ', true)).toBe('');
    expect(textToSend(' Look ', true)).toBe('Look');
  });
});

describe('charactersLeftText', () => {
  it('says nothing until the last 10% of the limit', () => {
    expect(charactersLeftText(0, 1000)).toBeNull();
    expect(charactersLeftText(899, 1000)).toBeNull();
  });

  it('counts down through the last 10%, to zero', () => {
    expect(charactersLeftText(900, 1000)).toBe('100 characters left');
    expect(charactersLeftText(998, 1000)).toBe('2 characters left');
    expect(charactersLeftText(999, 1000)).toBe('1 character left');
    expect(charactersLeftText(1000, 1000)).toBe('0 characters left');
  });

  it('says nothing without a usable limit', () => {
    expect(charactersLeftText(5000, undefined)).toBeNull();
    expect(charactersLeftText(0, 0)).toBeNull();
    expect(charactersLeftText(10, Number.NaN)).toBeNull();
  });
});

describe('createTypingThrottle', () => {
  it('lets the first change through, then at most one every 3 seconds', () => {
    const throttle = createTypingThrottle();
    expect(TYPING_INTERVAL_MS).toBe(3000);
    expect(throttle.shouldNotify(10_000)).toBe(true);
    expect(throttle.shouldNotify(10_500)).toBe(false);
    expect(throttle.shouldNotify(12_999)).toBe(false);
    expect(throttle.shouldNotify(13_000)).toBe(true);
    expect(throttle.shouldNotify(15_999)).toBe(false);
    expect(throttle.shouldNotify(20_000)).toBe(true);
  });

  it('keeps time for each composer separately', () => {
    const a = createTypingThrottle();
    const b = createTypingThrottle();
    expect(a.shouldNotify(1000)).toBe(true);
    expect(b.shouldNotify(1000)).toBe(true);
  });
});

describe('createTypingSignals', () => {
  it('starts with the first change that leaves something in the field, then at most every 3 seconds', () => {
    const typing = createTypingSignals();
    expect(typing.change('H', 10_000)).toBe('start');
    expect(typing.change('He', 10_500)).toBeNull();
    expect(typing.change('Hel', 12_999)).toBeNull();
    expect(typing.change('Hell', 13_000)).toBe('start');
    expect(typing.change('Hello', 14_000)).toBeNull();
  });

  it('never starts for an empty field, or one with only spaces and line breaks', () => {
    const typing = createTypingSignals();
    expect(typing.change('', 1000)).toBeNull();
    expect(typing.change('  ', 1100)).toBeNull();
    expect(typing.change(' \n ', 1200)).toBeNull();
    expect(typing.change(' a', 1300)).toBe('start');
  });

  it('stops once the field is emptied after a start, and starts again at once after that', () => {
    const typing = createTypingSignals();
    expect(typing.change('Hi', 1000)).toBe('start');
    expect(typing.change('', 1500)).toBe('stop');
    // Nothing more to stop.
    expect(typing.change(' ', 1600)).toBeNull();
    // Within 3 seconds of the last start, but after a stop: the others were told it ended.
    expect(typing.change('Hey', 1700)).toBe('start');
  });

  it('stops when the draft ends (sent, edited instead, the composer gone), only after a start', () => {
    const typing = createTypingSignals();
    expect(typing.end()).toBeNull();
    typing.change('Lunch?', 1000);
    expect(typing.end()).toBe('stop');
    expect(typing.end()).toBeNull();
    expect(typing.change('Lunch at 2?', 1200)).toBe('start');
  });

  it('keeps each composer separately, at the composer’s interval', () => {
    const a = createTypingSignals();
    const b = createTypingSignals(1000);
    expect(a.change('x', 0)).toBe('start');
    expect(b.change('x', 0)).toBe('start');
    expect(a.change('xy', 1000)).toBeNull();
    expect(b.change('xy', 1000)).toBe('start');
  });
});

describe('composerInputHeights', () => {
  const { lineHeight } = typeRamp.mobile.bodySm;

  it('is one line as tall as the touch target, with the line centred, and grows to 6 lines before it scrolls', () => {
    expect(COMPOSER_MAX_LINES).toBe(6);
    for (const minTouchTarget of [44, 48]) {
      const { paddingVertical, minHeight, maxHeight } = composerInputHeights({ lineHeight, minPaddingVertical: 8, minTouchTarget });
      expect(minHeight).toBe(minTouchTarget);
      expect(lineHeight + paddingVertical * 2).toBe(minTouchTarget);
      expect(maxHeight).toBe(lineHeight * 6 + paddingVertical * 2);
    }
  });

  it('keeps the minimum padding when a line is taller than the touch target', () => {
    expect(composerInputHeights({ lineHeight: 40, minPaddingVertical: 8, minTouchTarget: 44 })).toEqual({
      paddingVertical: 8,
      minHeight: 56,
      maxHeight: 256,
    });
  });
});

describe('sendButtonColors', () => {
  it('fills Send with the accent, one step darker while pressed', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      expect(sendButtonColors(c, { pressed: false, disabled: false })).toEqual({ background: c.accentBackground, icon: c.staticWhite });
      expect(sendButtonColors(c, { pressed: true, disabled: false })).toEqual({ background: c.accentBackgroundDown, icon: c.staticWhite });
    }
  });

  it('greys Send out while it is disabled', () => {
    for (const scheme of schemes) {
      const c = colors[scheme];
      expect(sendButtonColors(c, { pressed: true, disabled: true })).toEqual({ background: c.disabledBackground, icon: c.disabledContent });
    }
  });

  it('keeps the arrow at least 3:1 against the accent in both schemes', () => {
    for (const scheme of schemes) {
      for (const pressed of [false, true]) {
        const { background, icon } = sendButtonColors(colors[scheme], { pressed, disabled: false });
        expect(contrast(icon, background), scheme).toBeGreaterThanOrEqual(3);
      }
    }
  });
});

describe('replyingToText', () => {
  it('names who the reply answers', () => {
    expect(replyingToText('Ada Lovelace')).toBe('Replying to Ada Lovelace');
  });
});

describe('canSave', () => {
  it('lets an edit be saved with text, or empty when the message has attachments', () => {
    expect(canSave('Fixed', {})).toBe(true);
    expect(canSave('  ', {})).toBe(false);
    expect(canSave('  ', { allowEmpty: true })).toBe(true);
  });

  it('waits while it saves, and not at all while the composer is disabled', () => {
    expect(canSave('Fixed', { isSaving: true })).toBe(false);
    expect(canSave('Fixed', { isDisabled: true })).toBe(false);
  });
});

describe('editHasChanges', () => {
  it('compares the text as it would be saved, trimmed', () => {
    expect(editHasChanges('Lunch at one?', 'Lunch at one?')).toBe(false);
    expect(editHasChanges(' Lunch at one? ', 'Lunch at one?')).toBe(false);
    expect(editHasChanges('Lunch at two?', 'Lunch at one?')).toBe(true);
  });
});

describe('composerDraft', () => {
  const writing: ComposerDraft = { text: 'Half a thought', stash: null, editingKey: null };

  it('puts the message’s text in the field to edit it, keeping what was being written', () => {
    expect(composerDraft(writing, { key: 'm-1', text: 'Lunch at one?' })).toEqual({ text: 'Lunch at one?', stash: 'Half a thought', editingKey: 'm-1' });
  });

  it('gives back what was being written once the edit ends', () => {
    const editing = composerDraft(writing, { key: 'm-1', text: 'Lunch at one?' });
    expect(composerDraft({ ...editing, text: 'Lunch at two?' }, null)).toEqual({ text: 'Half a thought', stash: null, editingKey: null });
  });

  it('keeps the first draft when another message is edited straight after', () => {
    const editing = composerDraft(writing, { key: 'm-1', text: 'One' });
    expect(composerDraft(editing, { key: 'm-2', text: 'Two' })).toEqual({ text: 'Two', stash: 'Half a thought', editingKey: 'm-2' });
  });

  it('leaves the field alone while nothing changes', () => {
    const editing = composerDraft(writing, { key: 'm-1', text: 'One' });
    const typed = { ...editing, text: 'One more' };
    expect(composerDraft(typed, { key: 'm-1', text: 'One' })).toBe(typed);
    expect(composerDraft(writing, null)).toBe(writing);
  });
});
