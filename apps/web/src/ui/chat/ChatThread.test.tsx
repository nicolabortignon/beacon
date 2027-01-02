import {initialsHueFor} from '@beacon/tokens';
import {Provider} from '@react-spectrum/s2';
// The style macro, called as a plain function, names the classes a macro call would make.
import {style} from '@react-spectrum/s2/style';
import {fireEvent, render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {ReactNode} from 'react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {announce} from '../announce';
import type {ChatMessage} from './chatModel';
import {ChatThread, type ChatThreadProps} from './ChatThread';

// What it says is the announcer's business (see announce.test.ts); here, only that it asks.
vi.mock('../announce', () => ({announce: vi.fn()}));

// Local times, so calendar days are the reader's whatever the machine's time zone.
const at = (day: number, hour: number, minute: number) =>
  new Date(2027, 0, day, hour, minute).toISOString();
// Friday 8 January 2027, midday.
const now = new Date(2027, 0, 8, 12, 0).getTime();

function ada(id: string, sentAt: string, text: string): ChatMessage {
  return {id, authorId: 'ada', authorName: 'Ada Lovelace', text, sentAt, isOwn: false};
}
function ben(id: string, sentAt: string, text: string): ChatMessage {
  return {id, authorId: 'ben', authorName: 'Ben Carter', text, sentAt, isOwn: false};
}
function mine(
  id: string,
  sentAt: string,
  text: string,
  status?: ChatMessage['status']
): ChatMessage {
  return {id, authorId: 'me', authorName: 'Maya Lindqvist', text, sentAt, isOwn: true, status};
}

const conversation: ChatMessage[] = [
  ada('m1', at(7, 17, 30), 'See you tomorrow'),
  ada('m2', at(8, 9, 0), 'Lunch?'),
  ada('m3', at(8, 9, 2), 'At noon'),
  mine('m4', at(8, 9, 10), 'Yes', 'seen')
];

function S2({children}: {children: ReactNode}) {
  return <Provider locale="en-GB">{children}</Provider>;
}

function renderThread(props: Partial<ChatThreadProps> = {}) {
  const user = userEvent.setup();
  const all: ChatThreadProps = {
    'aria-label': 'Messages with Ada Lovelace',
    messages: conversation,
    now,
    ...props
  };
  const result = render(<ChatThread {...all} />, {wrapper: S2});
  return {
    user,
    ...result,
    rerender: (changes: Partial<ChatThreadProps>) =>
      result.rerender(<ChatThread {...all} {...changes} />)
  };
}

const thread = () => screen.getByRole('region', {name: 'Messages with Ada Lovelace'});
const items = () => screen.getAllByRole('listitem');

/** The text a screen reader reads in `element`: hidden parts and buttons left out. */
function spoken(element: Element): string {
  let text = '';
  for (const node of element.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? '';
    else if (
      node instanceof Element &&
      node.getAttribute('aria-hidden') !== 'true' &&
      node.tagName !== 'BUTTON'
    ) {
      text += spoken(node);
    }
  }
  return text;
}

beforeEach(() => {
  vi.mocked(announce).mockClear();
});

describe('ChatThread', () => {
  it('is a scrollable region named by its label that the keyboard can reach', () => {
    renderThread();

    expect(thread().tabIndex).toBe(0);
    // Announcements go through the shared announcer, not a log region.
    expect(screen.queryByRole('log')).toBeNull();
    expect(thread().closest('[aria-live]')).toBeNull();
  });

  it('keeps its messages’ hidden words inside it, so a long thread doesn’t lengthen the page', () => {
    renderThread();
    // Each message's spoken words are a VisuallyHidden span, absolutely positioned at its place in
    // the thread. Their containing block is the nearest positioned ancestor: without one here, it
    // was the frame outside the scroller, and a 34-message thread's spans stretched the window's
    // scroll 2,000px past the app frame into empty grey. Positioned, the scroller holds them.
    const classesOf = (styles: string) =>
      styles.split(' ').filter(name => name !== '' && !name.startsWith('-macro-static-'));
    const positioned = classesOf(style({position: 'relative'}));

    expect(positioned.length).toBeGreaterThan(0);
    expect(thread().className.split(' ')).toEqual(expect.arrayContaining(positioned));
  });

  it('marks each local day with a heading, so screen reader users can jump between days', () => {
    renderThread();

    const headings = screen.getAllByRole('heading', {level: 2});
    expect(headings.map(heading => heading.textContent)).toEqual(['Yesterday', 'Today']);
  });

  it('takes the heading level the page needs', () => {
    renderThread({headingLevel: 3});

    expect(screen.getAllByRole('heading', {level: 3})).toHaveLength(2);
  });

  it('reads each message as who wrote it, when, and what it says', () => {
    renderThread();

    expect(items().map(item => spoken(item).trim())).toEqual([
      'Ada Lovelace, 17:30: See you tomorrow',
      'Ada Lovelace, 09:00: Lunch?',
      'Ada Lovelace, 09:02: At noon',
      // The receipt under it follows, in a line of its own.
      'You, 09:10: YesSeen'
    ]);
    for (const [index, item] of items().entries()) {
      const time = item.querySelector('time');
      expect(time?.getAttribute('dateTime')).toBe(conversation[index]!.sentAt);
    }
  });

  it('shows the author’s initials, name and time once, at the start of a group', () => {
    renderThread();
    const [yesterday, lunch, noon] = items();

    expect(within(yesterday!).getByText('Ada Lovelace')).toBeDefined();
    expect(within(lunch!).getByText('Ada Lovelace')).toBeDefined();
    expect(within(lunch!).getByText('AL')).toBeDefined();
    expect(within(noon!).queryByText('Ada Lovelace')).toBeNull();
    expect(within(noon!).queryByText('AL')).toBeNull();
  });

  it('marks where unread messages start with a heading, and shows their author again', () => {
    renderThread({lastReadMessageId: 'm2'});
    const [, lunch, noon] = items();

    const line = screen.getByRole('heading', {level: 2, name: 'Unread messages'});
    expect(lunch!.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.compareDocumentPosition(noon!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(noon!).getByText('Ada Lovelace')).toBeDefined();
    expect(items()).toHaveLength(4);
  });

  it('draws no unread line when only the reader wrote since, or the last read isn’t loaded', () => {
    const {rerender} = renderThread({lastReadMessageId: 'm3'});
    expect(screen.queryByRole('heading', {name: 'Unread messages'})).toBeNull();

    rerender({lastReadMessageId: 'older'});
    expect(screen.queryByRole('heading', {name: 'Unread messages'})).toBeNull();
  });

  it('shows each author’s initials in their own colour', () => {
    renderThread();

    expect(within(items()[1]!).getByText('AL').dataset.hue).toBe(initialsHueFor('ada'));
  });

  it('shows the author’s photo at the start of their group, hidden from screen readers', () => {
    const photo = {thumb: '/api/v1/media/ada/thumb', large: '/api/v1/media/ada/large'};
    renderThread({messages: conversation.map(message => ({...message, authorPhoto: photo}))});

    const image = items()[1]!.querySelector('img');
    expect(image?.getAttribute('src')).toBe(photo.thumb);
    expect(image?.closest('[aria-hidden="true"]')).not.toBeNull();
    // Only at the start of a group, and never on the reader's own.
    expect(items()[2]!.querySelector('img')).toBeNull();
    expect(items()[3]!.querySelector('img')).toBeNull();
  });

  it('puts the line after the reader’s own last read message, before the next from someone else', () => {
    const messages = [
      ada('m1', at(8, 9, 0), 'Lunch?'),
      mine('m2', at(8, 9, 1), 'Where?'),
      mine('m3', at(8, 9, 2), 'Anywhere is fine'),
      ada('m4', at(8, 9, 3), 'The usual')
    ];
    renderThread({messages, lastReadMessageId: 'm2'});

    const line = screen.getByRole('heading', {name: 'Unread messages'});
    const [, , anywhere, usual] = items();
    expect(anywhere!.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.compareDocumentPosition(usual!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('puts the day first, then the line, when the first unread message starts a new day', () => {
    renderThread({lastReadMessageId: 'm1'});

    expect(screen.getAllByRole('heading').map(heading => heading.textContent)).toEqual([
      'Yesterday',
      'Today',
      'Unread messages'
    ]);
  });

  it('shows no name or initials on the reader’s own messages', () => {
    renderThread();
    const own = items()[3]!;

    expect(within(own).queryByText('Maya Lindqvist')).toBeNull();
    expect(within(own).queryByText('ML')).toBeNull();
  });

  it('puts the receipt under the reader’s last message only', () => {
    renderThread({
      messages: [
        mine('m1', at(8, 9, 0), 'Morning', 'seen'),
        ada('m2', at(8, 9, 1), 'Morning!'),
        mine('m3', at(8, 9, 2), 'Coffee?', 'sending')
      ]
    });

    expect(within(items()[0]!).queryByText('Seen')).toBeNull();
    expect(within(items()[2]!).getByText('Sending…')).toBeDefined();
  });

  it('marks every failed message "Not sent", with a button to try again', async () => {
    const onRetry = vi.fn();
    const {user} = renderThread({
      onRetry,
      messages: [
        mine('m1', at(8, 9, 0), 'First', 'failed'),
        mine('m2', at(8, 9, 1), 'Second', 'sent')
      ]
    });
    const failed = items()[0]!;

    expect(spoken(failed).trim()).toBe('You, 09:00: First, Not sent');
    expect(within(items()[1]!).getByText('Sent')).toBeDefined();
    await user.click(within(failed).getByRole('button', {name: 'Try again'}));
    expect(onRetry).toHaveBeenCalledWith('m1');
  });

  it('offers to discard a failed message, when asked to, and keeps focus in the thread', async () => {
    const onDiscard = vi.fn();
    const {user, rerender} = renderThread({
      messages: [mine('m1', at(8, 9, 0), 'First', 'failed')]
    });
    expect(within(items()[0]!).queryByRole('button', {name: 'Discard'})).toBeNull();

    rerender({messages: [mine('m1', at(8, 9, 0), 'First', 'failed')], onDiscard});
    const discard = within(items()[0]!).getByRole('button', {name: 'Discard'});
    // Which message it discards is said with it, as "Try again"'s is.
    expect(discard.getAttribute('aria-describedby')).toBe(
      items()[0]!.querySelector('[id]')?.id
    );
    await user.click(discard);

    expect(onDiscard).toHaveBeenCalledWith('m1');
    expect(document.activeElement).toBe(screen.getByRole('region'));
  });

  it('draws its messages again only when they change, not whenever its page does', () => {
    const renderBody = vi.fn((message: ChatMessage) => message.text);
    const messages = [...conversation, mine('m5', at(8, 9, 11), 'Again?', 'failed')];
    const props = {messages, renderBody, onRetry: vi.fn(), onDiscard: vi.fn()};
    const {rerender} = renderThread(props);
    expect(renderBody).toHaveBeenCalledTimes(messages.length);

    // The page around it changes (an upload's progress, say): the same messages, and handlers
    // that may be new each time.
    rerender({...props, onRetry: vi.fn(), onDiscard: vi.fn(), typingNames: ['Ada Lovelace']});
    expect(renderBody).toHaveBeenCalledTimes(messages.length);

    // A new message is drawn, alone.
    rerender({...props, messages: [...messages, ada('m6', at(8, 9, 12), 'Yes')]});
    expect(renderBody).toHaveBeenCalledTimes(messages.length + 1);
  });

  it('shows who is typing below the last message, in a status line screen readers hear change', () => {
    const {rerender} = renderThread();
    // There before anyone types (so screen readers pick up the change), and holding its line.
    const line = screen.getByRole('status');
    expect(line.textContent).toBe('');

    rerender({typingNames: ['Ada Lovelace']});
    expect(line.textContent).toBe('Ada Lovelace is typing…');
    const last = items().at(-1)!;
    expect(last.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    rerender({typingNames: ['Ada Lovelace', 'Ben Carter']});
    expect(line.textContent).toBe('Ada Lovelace and Ben Carter are typing…');
    rerender({typingNames: []});
    expect(screen.getByRole('status')).toBe(line);
    expect(line.textContent).toBe('');
    // The polite line speaks for itself; the shared announcer isn't asked.
    expect(announce).not.toHaveBeenCalled();
  });

  it('keeps a message’s line breaks and shows HTML in it as text', () => {
    renderThread({messages: [ada('m1', at(8, 9, 0), 'One\nTwo <b>three</b>')]});

    expect(items()[0]!.querySelector('b')).toBeNull();
    expect(items()[0]!.textContent).toContain('One\nTwo <b>three</b>');
  });

  it('caps a bubble at 85% of the thread, and at the readable measure on a wide one', () => {
    renderThread();
    // The classes a style sets, without the marker each style() call adds for itself.
    const classesOf = (styles: string) =>
      styles.split(' ').filter(name => name !== '' && !name.startsWith('-macro-static-'));
    const capped = classesOf(style({maxWidth: '[min(85%, 66ch)]'}));
    const bubbles = [screen.getByText('Lunch?'), screen.getByText('Yes')].map(
      text => text.closest('[id]') as HTMLElement
    );

    expect(capped.length).toBeGreaterThan(0);
    for (const bubble of bubbles) {
      expect(bubble.className.split(' ')).toEqual(expect.arrayContaining(capped));
    }
  });

  it('renders message bodies with renderBody when given', () => {
    renderThread({renderBody: message => <strong>{message.text.toUpperCase()}</strong>});

    expect(within(items()[1]!).getByText('LUNCH?').tagName).toBe('STRONG');
    expect(spoken(items()[1]!).trim()).toBe('Ada Lovelace, 09:00: LUNCH?');
  });

  it('shows a message’s attachments above its text, with renderAttachments', () => {
    const renderAttachments = vi.fn((message: ChatMessage) => (
      <span>{`Media of ${message.id}`}</span>
    ));
    renderThread({
      renderAttachments,
      messages: [
        {...ada('m1', at(8, 9, 0), 'The agenda'), attachmentSummary: 'File'},
        ada('m2', at(8, 9, 1), 'Lunch?')
      ]
    });

    expect(spoken(items()[0]!).trim()).toBe('Ada Lovelace, 09:00: Media of m1The agenda');
    // Asked only for a message that has some.
    expect(renderAttachments.mock.calls.map(([message]) => message.id)).toEqual(['m1']);
    expect(spoken(items()[1]!).trim()).toBe('Ada Lovelace, 09:01: Lunch?');
  });

  it('shows only the attachments of a message that has no text', () => {
    const renderBody = vi.fn((message: ChatMessage) => <strong>{message.text}</strong>);
    renderThread({
      renderBody,
      renderAttachments: message => <span>{`Media of ${message.id}`}</span>,
      messages: [{...mine('m1', at(8, 9, 0), '', 'sending'), attachmentSummary: '2 photos'}]
    });

    expect(spoken(items()[0]!).trim()).toBe('You, 09:00: Media of m1Sending…');
    expect(renderBody).not.toHaveBeenCalled();
  });

  it('shows no attachments on a deleted message, only its tombstone', () => {
    const renderAttachments = vi.fn(() => <span>Media</span>);
    renderThread({
      renderAttachments,
      messages: [
        {
          ...ada('m1', at(8, 9, 0), ''),
          attachmentSummary: 'Photo',
          deletedAt: at(8, 10, 0),
          removedByModerator: false
        }
      ]
    });

    expect(spoken(items()[0]!).trim()).toBe('Ada Lovelace, 09:00: This message was deleted');
    expect(renderAttachments).not.toHaveBeenCalled();
  });

  it('shows a message a moderator removed as a tombstone in its place, with its time', () => {
    const renderBody = vi.fn((message: ChatMessage) => <strong>{message.text}</strong>);
    renderThread({
      renderBody,
      messages: [
        ada('m1', at(8, 9, 0), 'Lunch?'),
        {...ada('m2', at(8, 9, 2), ''), deletedAt: at(8, 10, 0), removedByModerator: true},
        ada('m3', at(8, 9, 3), 'At noon')
      ]
    });
    const [, removed] = items();

    expect(spoken(removed!).trim()).toBe('Ada Lovelace, 09:02: Removed by a moderator');
    expect(removed!.querySelector('time')?.getAttribute('dateTime')).toBe(at(8, 9, 2));
    // Still in Ada's group: no name or initials of its own.
    expect(within(removed!).queryByText('Ada Lovelace')).toBeNull();
    expect(within(removed!).queryByText('AL')).toBeNull();
    // Its body isn't drawn, empty or not.
    expect(renderBody).toHaveBeenCalledTimes(2);
    expect(renderBody.mock.calls.map(([message]) => message.id)).toEqual(['m1', 'm3']);
    expect(removed!.querySelector('strong')).toBeNull();
  });

  it('says "This message was deleted" for one its author deleted', () => {
    renderThread({
      messages: [
        {...ada('m1', at(8, 9, 0), ''), deletedAt: at(8, 10, 0), removedByModerator: false}
      ]
    });

    expect(spoken(items()[0]!).trim()).toBe('Ada Lovelace, 09:00: This message was deleted');
  });

  it('gives the reader’s own removed message no receipt', () => {
    renderThread({
      messages: [
        {...mine('m1', at(8, 9, 0), '', 'sent'), deletedAt: at(8, 10, 0), removedByModerator: true}
      ]
    });

    expect(spoken(items()[0]!).trim()).toBe('You, 09:00: Removed by a moderator');
    expect(within(items()[0]!).queryByText('Sent')).toBeNull();
  });

  it('shows progress at the top while older messages load', () => {
    renderThread({isLoadingOlder: true});

    const progress = screen.getByRole('progressbar', {name: 'Loading older messages'});
    expect(
      progress.compareDocumentPosition(items()[0]!) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('opens with its first line above the oldest message, as text rather than a message', () => {
    renderThread({startNote: 'You can read messages sent since you joined'});

    const note = within(thread()).getByText('You can read messages sent since you joined');
    // Screen readers reach it first, and it isn't one of the messages.
    expect(
      note.compareDocumentPosition(screen.getAllByRole('heading')[0]!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(note.closest('li, ol')).toBeNull();
    expect(items()).toHaveLength(conversation.length);
  });

  it('keeps its first line until the oldest message is loaded', () => {
    const {rerender} = renderThread({
      startNote: 'You can read messages sent since you joined',
      onLoadOlder: () => {},
      isLoadingOlder: true
    });

    expect(screen.queryByText('You can read messages sent since you joined')).toBeNull();
    rerender({onLoadOlder: undefined, isLoadingOlder: false});
    expect(screen.getByText('You can read messages sent since you joined')).toBeDefined();
  });

  it('shows its first line with no messages yet', () => {
    renderThread({messages: [], startNote: 'You can read messages sent since you joined'});

    expect(
      within(thread()).getByText('You can read messages sent since you joined')
    ).toBeDefined();
  });
});

describe('ChatThread announcements', () => {
  it('announces a message someone else sends while the thread is open', () => {
    const {rerender} = renderThread();

    rerender({messages: [...conversation, ben('m5', at(8, 9, 12), 'On my way')]});

    expect(announce).toHaveBeenCalledExactlyOnceWith('Ben Carter: On my way');
  });

  it('announces nothing on first render, for the reader’s own, or for older messages', () => {
    const {rerender} = renderThread({messages: conversation.slice(1)});
    expect(announce).not.toHaveBeenCalled();

    rerender({messages: [...conversation.slice(1), mine('m5', at(8, 9, 12), 'Bye')]});
    rerender({messages: [...conversation, mine('m5', at(8, 9, 12), 'Bye')]});

    expect(announce).not.toHaveBeenCalled();
  });

  it('announces nothing when a message becomes a tombstone in its place', () => {
    const {rerender} = renderThread();
    const [first, second, ...rest] = conversation;

    const removed = {...second!, text: '', deletedAt: at(8, 10, 0), removedByModerator: true};
    rerender({messages: [first!, removed, ...rest]});

    expect(spoken(items()[1]!).trim()).toBe('Ada Lovelace, 09:00: Removed by a moderator');
    expect(announce).not.toHaveBeenCalled();
  });
});

describe('ChatThread scrolling', () => {
  // jsdom has no layout: the thread's content is this tall, in a view 500px high.
  let contentHeight = 2000;
  beforeEach(() => {
    contentHeight = 2000;
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => contentHeight);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500);
  });

  function scrollTo(top: number) {
    thread().scrollTop = top;
    fireEvent.scroll(thread());
  }

  const newMessage = ben('m5', at(8, 9, 12), 'On my way');

  it('starts at the latest message', () => {
    renderThread();

    expect(thread().scrollTop).toBe(2000);
  });

  it('opens at the unread line when what follows it doesn’t fit, then follows as usual', () => {
    // The line is 900px down the content; everything else sits at the top.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element
    ) {
      const isLine = this.tagName === 'H2' && this.textContent === 'Unread messages';
      return DOMRect.fromRect({y: isLine ? 900 : 0});
    });
    const {rerender} = renderThread({lastReadMessageId: 'm2'});

    expect(thread().scrollTop).toBe(888);
    expect(screen.queryByRole('button', {name: 'New messages'})).toBeNull();

    rerender({messages: [...conversation, newMessage], lastReadMessageId: 'm2'});
    expect(thread().scrollTop).toBe(888);
    expect(screen.getByRole('button', {name: 'New messages'})).toBeDefined();
  });

  /** The unread line is `lineY` px down the content; everything else sits at the top. */
  function placeLine(lineY: number) {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element
    ) {
      const isLine = this.tagName === 'H2' && this.textContent === 'Unread messages';
      return DOMRect.fromRect({y: isLine ? lineY : 0});
    });
  }

  it('opens at the line when its first messages arrive after it was drawn empty', () => {
    placeLine(900);
    contentHeight = 0;
    const {rerender} = renderThread({messages: [], lastReadMessageId: 'm2'});

    contentHeight = 2000;
    rerender({messages: conversation, lastReadMessageId: 'm2'});

    expect(thread().scrollTop).toBe(888);
    // Loading isn't news.
    expect(announce).not.toHaveBeenCalled();
  });

  it('opens at the latest message when everything from the line down fits', () => {
    placeLine(1700);
    renderThread({lastReadMessageId: 'm2'});

    expect(thread().scrollTop).toBe(1500);
  });

  it('keeps the reader’s place when older messages bring the line in later', () => {
    placeLine(300);
    const onLoadOlder = vi.fn();
    // The last read message (m1) isn't loaded yet, so there's no line.
    const {rerender} = renderThread({
      messages: conversation.slice(1),
      lastReadMessageId: 'm1',
      onLoadOlder
    });
    expect(screen.queryByRole('heading', {name: 'Unread messages'})).toBeNull();
    scrollTo(40);

    contentHeight = 2400;
    rerender({messages: conversation, lastReadMessageId: 'm1', onLoadOlder});

    expect(screen.getByRole('heading', {name: 'Unread messages'})).toBeDefined();
    expect(thread().scrollTop).toBe(440);
    expect(announce).not.toHaveBeenCalled();
  });

  it('stays at the bottom when new messages arrive and the reader is there', () => {
    const {rerender} = renderThread();
    scrollTo(1500);

    contentHeight = 2100;
    rerender({messages: [...conversation, newMessage]});

    expect(thread().scrollTop).toBe(2100);
    expect(screen.queryByRole('button', {name: 'New messages'})).toBeNull();
  });

  it('offers "New messages" to a reader who scrolled up, taking them to the latest', async () => {
    const {user, rerender} = renderThread();
    scrollTo(600);

    contentHeight = 2100;
    rerender({messages: [...conversation, newMessage]});

    expect(thread().scrollTop).toBe(600);
    await user.click(screen.getByRole('button', {name: 'New messages'}));
    expect(thread().scrollTop).toBe(2100);
    expect(document.activeElement).toBe(thread());
    expect(screen.queryByRole('button', {name: 'New messages'})).toBeNull();
  });

  it('drops "New messages" once the reader scrolls down to them', () => {
    const {rerender} = renderThread();
    scrollTo(600);
    contentHeight = 2100;
    rerender({messages: [...conversation, newMessage]});

    scrollTo(1600);

    expect(screen.queryByRole('button', {name: 'New messages'})).toBeNull();
  });

  it('goes to the bottom when the reader sends a message, wherever they were', () => {
    const {rerender} = renderThread();
    scrollTo(600);

    contentHeight = 2100;
    rerender({messages: [...conversation, mine('m5', at(8, 9, 12), 'Bye', 'sending')]});

    expect(thread().scrollTop).toBe(2100);
  });

  it('asks for older messages near the top, and keeps the reader’s place when they come', () => {
    const onLoadOlder = vi.fn();
    const {rerender} = renderThread({messages: conversation.slice(2), onLoadOlder});
    onLoadOlder.mockClear();

    scrollTo(40);
    expect(onLoadOlder).toHaveBeenCalledOnce();
    // Once per visit to the top, not on every scroll event there.
    scrollTo(30);
    expect(onLoadOlder).toHaveBeenCalledOnce();

    contentHeight = 2600;
    rerender({messages: conversation, onLoadOlder});

    // 600px of older messages above: still 30px into what was the top.
    expect(thread().scrollTop).toBe(630);
  });
});
