import type {LiveState, ModerationCase} from '@beacon/core';
// The style macro, called as a plain function, names the classes a macro call would make.
import {style} from '@react-spectrum/s2/style';
import {act, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {formatDateTime} from '../lib/format';
import {moderationKeys} from '../lib/moderation';
import {admin, member, owner} from '../test/fixtures';
import {json, type MockRoutes, problem} from '../test/mockApi';
import {
  caseId,
  caseReport,
  ENGINES_GROUP,
  moderationCase,
  moderationQueue,
  PARENT_COMMENT_ID,
  REPORTED_COMMENT_ID,
  REPORTED_POST_ID,
  resolved,
  snapshot
} from '../test/moderationQueueFixtures';
import {renderApp} from '../test/renderApp';
import {setScreenWidth} from '../test/screenWidth';
import {hasStyle} from '../test/styles';
import {breadcrumbsBox} from '../ui/breadcrumbs';

const CASE = 'GET /api/v1/moderation/cases/:id';
const DISMISS = 'POST /api/v1/moderation/cases/:id/dismiss';
const REMOVE = 'POST /api/v1/moderation/cases/:id/remove';

function renderCase(c: ModerationCase, routes: MockRoutes = {}) {
  return renderApp(`/moderation/${c.id}`, {
    routes: {...moderationQueue({cases: [c]}), ...routes}
  });
}

const main = () => screen.getByRole('main');

/** The classes a style sets, without the marker each style() call adds for itself. */
function classesOf(styles: string): string[] {
  return styles.split(' ').filter(name => name !== '' && !name.startsWith('-macro-static-'));
}

/** A live item the case gives no IDs for. */
const NOT_OPENABLE = {
  state: 'visible',
  editedAt: null,
  postId: null,
  commentId: null,
  commentParentId: null
} as const;

describe('moderation case', () => {
  it('shows what was reported as text through the Beacon Markdown renderer, never as HTML', async () => {
    const c = moderationCase(1, {
      snapshots: [
        snapshot(1, {
          body: '**Cheap** watches <img src=x onerror=alert(1)> [here](https://example.test)',
          createdAt: '2027-01-04T16:00:00Z',
          editedAt: '2027-01-04T17:30:00Z',
          attachments: [
            {
              kind: 'image',
              name: 'watch.png',
              contentType: 'image/png',
              size: 2_400_000,
              width: 1200,
              height: 800,
              altText: 'A gold watch'
            },
            {
              kind: 'file',
              name: 'prices.pdf',
              contentType: 'application/pdf',
              size: 15_400,
              width: null,
              height: null,
              altText: ''
            }
          ],
          pollOptions: ['Gold', 'Silver']
        })
      ]
    });
    renderCase(c);

    expect(
      await screen.findByRole('heading', {level: 1, name: 'Report about a post'})
    ).toBeDefined();
    const crumbs = screen.getByRole('navigation', {name: 'Breadcrumbs'});
    // S2 draws the crumbs twice, once to measure them.
    const [reports] = within(crumbs).getAllByRole('link', {name: 'Reports'});
    expect(reports?.getAttribute('href')).toBe('/moderation');
    expect(within(crumbs).getAllByText('Report about a post').length).toBeGreaterThan(0);
    // Kept from widening the page by S2's hidden copy of the crumbs.
    expect(hasStyle(crumbs, breadcrumbsBox)).toBe(true);

    const reported = within(main()).getByRole('region', {name: 'What was reported'});
    expect(within(reported).getByText('Cheap').tagName).toBe('STRONG');
    expect(reported.querySelector('img')).toBeNull();
    expect(reported.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(within(reported).getByRole('link', {name: /^here/}).getAttribute('href')).toBe(
      'https://example.test'
    );
    expect(reported.textContent).toContain(`Written ${formatDateTime('2027-01-04T16:00:00Z')}`);
    expect(reported.textContent).toContain(`Edited ${formatDateTime('2027-01-04T17:30:00Z')}`);
    expect(within(reported).getByText('watch.png')).toBeDefined();
    expect(within(reported).getByText('Image · 2.4 MB · 1200 × 800 pixels')).toBeDefined();
    expect(within(reported).getByText('Description: A gold watch')).toBeDefined();
    expect(within(reported).getByText('prices.pdf')).toBeDefined();
    expect(within(reported).getByText('File · 15 KB')).toBeDefined();
    const poll = within(reported).getAllByRole('listitem').map(item => item.textContent);
    expect(poll).toEqual(expect.arrayContaining(['Gold', 'Silver']));
  });

  it('names the author and where it was, with the reasons and who reported it', async () => {
    const c = moderationCase(1, {
      reportCount: 2,
      reasons: [
        {reason: 'harassment', count: 1},
        {reason: 'spam', count: 1}
      ],
      reports: [
        caseReport(2, owner, {
          reason: 'harassment',
          note: 'Aimed at a new starter.\nSecond line',
          createdAt: '2027-01-05T11:00:00Z'
        }),
        caseReport(1, admin, {reason: 'spam', createdAt: '2027-01-05T09:00:00Z'})
      ]
    });
    renderCase(c);
    await screen.findByRole('heading', {level: 1, name: 'Report about a post'});
    await waitFor(() => expect(document.title).toBe('Report about a post · Northwind'));

    const reported = within(main()).getByRole('region', {name: 'What was reported'});
    const author = within(reported).getByRole('link', {name: member.displayName});
    expect(author.getAttribute('href')).toBe(`/people/${member.id}`);
    expect(within(reported).getByText('Software Engineer · Engineering')).toBeDefined();
    expect(within(reported).getByRole('link', {name: 'Engines'}).getAttribute('href')).toBe(
      `/groups/${ENGINES_GROUP.id}`
    );
    const reasons = within(main()).getByRole('region', {name: 'Reasons'});
    expect(reasons.textContent).toBe('ReasonsHarassment or bullying Spam');
    const reporters = within(main()).getByRole('region', {name: 'Who reported it'});
    const items = within(reporters).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0]!).getByRole('link', {name: owner.displayName})).toBeDefined();
    expect(items[0]?.textContent).toContain('Harassment or bullying');
    expect(items[0]?.textContent).toContain(formatDateTime('2027-01-05T11:00:00Z'));
    expect(within(items[0]!).getByText(/Aimed at a new starter/).textContent).toBe(
      'Aimed at a new starter.\nSecond line'
    );
    expect(items[1]?.textContent).toContain('Spam');
    expect(screen.getByText(`Opened ${formatDateTime(c.openedAt)}`)).toBeDefined();
    expect(screen.getByText(/· 2 reports/)).toBeDefined();
  });

  it('sets who reported it, and why, in the body type rather than the browser’s default', async () => {
    const c = moderationCase(1, {reports: [caseReport(1, owner, {reason: 'harassment'})]});
    renderCase(c);
    await screen.findByRole('heading', {level: 1, name: 'Report about a post'});

    const reporters = within(main()).getByRole('region', {name: 'Who reported it'});
    const reporter = within(reporters).getByRole('link', {name: owner.displayName});
    const reason = within(reporters).getByText('Harassment or bullying');
    // The inline link and the reason inherit their type from the line that holds them, which
    // must set it: without a font, the browser's default (a serif) showed through.
    const line = reason.parentElement!;
    expect(reporter.parentElement).toBe(line);
    const body = classesOf(style({font: 'body'}));
    expect(body.length).toBeGreaterThan(0);
    expect(line.className.split(' ')).toEqual(expect.arrayContaining(body));
  });

  it('keeps earlier versions behind a disclosure, newest first', async () => {
    const c = moderationCase(1, {
      snapshots: [
        snapshot(1, {body: 'First version', takenAt: '2027-01-04T09:00:00Z'}),
        snapshot(2, {body: 'Second version', takenAt: '2027-01-04T12:00:00Z'}),
        snapshot(3, {body: 'Latest version', takenAt: '2027-01-05T09:00:00Z'})
      ],
      reports: [caseReport(1, admin, {snapshotId: snapshot(1).id})]
    });
    const {user} = renderCase(c);
    await screen.findByRole('heading', {level: 1, name: 'Report about a post'});

    expect(screen.getByText('Latest version')).toBeDefined();
    const toggle = screen.getByRole('button', {name: 'Earlier versions (2)'});
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('First version').closest('[hidden]')).not.toBeNull();

    await user.click(toggle);

    const headings = screen.getAllByRole('heading', {level: 4}).map(h => h.textContent);
    expect(headings).toEqual([
      `As reported ${formatDateTime('2027-01-04T12:00:00Z')}`,
      `As reported ${formatDateTime('2027-01-04T09:00:00Z')}`
    ]);
    expect(screen.getByText('First version').closest('[hidden]')).toBeNull();
    // The one report saw the first version.
    const reporters = within(main()).getByRole('region', {name: 'Who reported it'});
    expect(reporters.textContent).toContain('An earlier version');
  });

  it.each<[LiveState, string]>([
    ['visible', 'Still visible'],
    ['edited', 'Edited since reported'],
    ['deleted', 'Deleted by its author'],
    ['removed', 'Removed by a moderator'],
    ['gone', 'No longer exists']
  ])('says what became of it when it is %s', async (state, label) => {
    renderCase(moderationCase(1, {live: {...moderationCase(1).live, state}}));
    await screen.findByRole('heading', {level: 1, name: 'Report about a post'});

    const reported = within(main()).getByRole('region', {name: 'What was reported'});
    expect(within(reported).getByText(label)).toBeDefined();
  });

  it('opens the post or the comment only when the case gives its address', async () => {
    const {unmount} = renderCase(moderationCase(1));
    expect(
      (await screen.findByRole('link', {name: 'Open the post'})).getAttribute('href')
    ).toBe(`/posts/${REPORTED_POST_ID}`);
    unmount();

    const comment = moderationCase(2, {
      contentKind: 'comment',
      live: {
        state: 'visible',
        editedAt: null,
        postId: REPORTED_POST_ID,
        commentId: REPORTED_COMMENT_ID,
        commentParentId: PARENT_COMMENT_ID
      }
    });
    const second = renderCase(comment);
    expect(
      (await screen.findByRole('link', {name: 'Open the comment'})).getAttribute('href')
    ).toBe(`/posts/${REPORTED_POST_ID}?comment=${PARENT_COMMENT_ID}&reply=${REPORTED_COMMENT_ID}`);
    second.unmount();

    renderCase(moderationCase(3, {live: {...moderationCase(3).live, postId: null}}));
    await screen.findByRole('heading', {level: 1, name: 'Report about a post'});
    expect(screen.queryByRole('link', {name: /^Open the/})).toBeNull();
  });

  it('shows a chat message with its author and the kind of chat, and no way to open it', async () => {
    renderCase(
      moderationCase(1, {
        contentKind: 'message',
        excerpt: null,
        place: {kind: 'conversation', group: null, conversationKind: 'direct'},
        live: NOT_OPENABLE
      })
    );

    expect(
      await screen.findByRole('heading', {level: 1, name: 'Report about a chat message'})
    ).toBeDefined();
    const reported = within(main()).getByRole('region', {name: 'What was reported'});
    expect(within(reported).getByText('One-to-one chat')).toBeDefined();
    expect(within(reported).getByRole('link', {name: member.displayName})).toBeDefined();
    expect(screen.queryByRole('link', {name: /^Open the/})).toBeNull();
  });

  it.each([
    ['named', ENGINES_GROUP, 'A deleted group (Engines)'],
    ['unnamed', null, 'A deleted group']
  ])('says a deleted group (%s) without linking it, or the post', async (_, group, label) => {
    renderCase(
      moderationCase(1, {
        place: {kind: 'deleted_group', group, conversationKind: null},
        live: NOT_OPENABLE
      })
    );
    await screen.findByRole('heading', {level: 1, name: 'Report about a post'});

    const reported = within(main()).getByRole('region', {name: 'What was reported'});
    expect(within(reported).getByText(label)).toBeDefined();
    expect(within(reported).queryByRole('link', {name: /Engines/})).toBeNull();
    expect(screen.queryByRole('link', {name: /^Open the/})).toBeNull();
  });

  it('dismisses after asking, with a note, then shows the decision in place of the buttons', async () => {
    const {user, api} = renderCase(moderationCase(1));
    await user.click(await screen.findByRole('button', {name: 'Dismiss…'}));

    const dialog = await screen.findByRole('alertdialog', {name: 'Dismiss this report?'});
    expect(dialog.textContent).toContain(
      'Nothing changes for the post, and the report is closed with no action.'
    );
    const field = within(dialog).getByRole('textbox', {name: 'Note (optional)'});
    expect(
      within(dialog).getByText('Moderators and admins can read this note, in the audit log too.')
    ).toBeDefined();
    await user.type(field, '  Not spam: a launch note.  ');
    await user.click(within(dialog).getByRole('button', {name: 'Dismiss'}));

    await waitFor(() =>
      expect(screen.queryByRole('alertdialog', {name: 'Dismiss this report?'})).toBeNull()
    );
    // The dialog closes at once; the request goes a few tasks later.
    await waitFor(() =>
      expect(api.calls(DISMISS).map(call => call.body)).toEqual([
        {note: 'Not spam: a launch note.'}
      ])
    );
    const decision = await screen.findByRole('region', {name: 'Decision'});
    expect(decision.textContent).toContain('Dismissed');
    expect(within(decision).getByRole('link', {name: owner.displayName})).toBeDefined();
    expect(decision.textContent).toContain('Not spam: a launch note.');
    expect(await screen.findByText('Report dismissed')).toBeDefined();
    expect(within(main()).queryByRole('button', {name: 'Dismiss…'})).toBeNull();
    expect(within(main()).queryByRole('button', {name: 'Remove…'})).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('heading', {name: 'Decision'}))
    );
  });

  it('removes after a destructive confirmation, sending no note when none is written', async () => {
    const {user, api} = renderCase(moderationCase(1, {contentKind: 'comment'}));
    await user.click(await screen.findByRole('button', {name: 'Remove…'}));

    const dialog = await screen.findByRole('alertdialog', {name: 'Remove this comment?'});
    expect(dialog.textContent).toContain(
      'It’s removed for everyone and shows as removed by a moderator. You can’t undo this.'
    );
    await user.click(within(dialog).getByRole('button', {name: 'Remove'}));

    expect(await screen.findByText('Comment removed')).toBeDefined();
    expect(api.calls(REMOVE).map(call => call.body)).toEqual([{note: null}]);
    const decision = await screen.findByRole('region', {name: 'Decision'});
    expect(decision.textContent).toContain('Removed');
    expect(decision.textContent).toContain('No note');
    expect(within(main()).getByText('Removed by a moderator')).toBeDefined();
  });

  it('starts every decision with an empty note, whatever was typed in one cancelled', async () => {
    const {user, api} = renderCase(moderationCase(1));
    const noteIn = (dialog: HTMLElement) =>
      within(dialog).getByRole('textbox', {name: 'Note (optional)'}) as HTMLTextAreaElement;
    const cancel = async (dialog: HTMLElement) => {
      await user.click(within(dialog).getByRole('button', {name: 'Cancel'}));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    };

    await user.click(await screen.findByRole('button', {name: 'Dismiss…'}));
    const dismiss = await screen.findByRole('alertdialog', {name: 'Dismiss this report?'});
    await user.type(noteIn(dismiss), 'Not spam: a launch note.');
    await cancel(dismiss);

    await user.click(screen.getByRole('button', {name: 'Remove…'}));
    const remove = await screen.findByRole('alertdialog', {name: 'Remove this post?'});
    expect(noteIn(remove).value).toBe('');
    await user.type(noteIn(remove), 'Spam, twice over.');
    await cancel(remove);

    await user.click(screen.getByRole('button', {name: 'Dismiss…'}));
    const again = await screen.findByRole('alertdialog', {name: 'Dismiss this report?'});
    expect(noteIn(again).value).toBe('');
    expect(api.calls(DISMISS)).toHaveLength(0);
    expect(api.calls(REMOVE)).toHaveLength(0);
  });

  it('refuses a note the server would refuse, saying why, until it is put right', async () => {
    const {user, api} = renderCase(moderationCase(1));
    await user.click(await screen.findByRole('button', {name: 'Remove…'}));
    const dialog = await screen.findByRole('alertdialog', {name: 'Remove this post?'});
    const field = within(dialog).getByRole('textbox', {name: 'Note (optional)'});

    await user.type(field, 'Looks \u202efine');

    expect(
      within(dialog).getByText('Remove characters that change the direction of text.')
    ).toBeDefined();
    const remove = within(dialog).getByRole('button', {name: 'Remove'});
    expect(remove.hasAttribute('disabled') || remove.getAttribute('aria-disabled') === 'true').toBe(
      true
    );
    await user.click(remove);
    expect(api.calls(REMOVE)).toHaveLength(0);

    // Pasted, then one more typed: typing all 501 took 2 of the test's 5 seconds on an idle
    // machine, enough to run out of time on a busy one.
    await user.clear(field);
    await user.paste('a'.repeat(500));
    expect(within(dialog).queryByText('Use at most 500 characters.')).toBeNull();
    await user.keyboard('a');
    expect(within(dialog).getByText('Use at most 500 characters.')).toBeDefined();
  });

  it('shows the decision someone else made first, and says so', async () => {
    const open = moderationCase(1);
    let decided = false;
    const {user} = renderCase(open, {
      [CASE]: () => json(decided ? resolved(open, 'removed', 'Handled') : open),
      [DISMISS]: () => {
        decided = true;
        return problem(409, 'case_resolved');
      }
    });
    await user.click(await screen.findByRole('button', {name: 'Dismiss…'}));
    const dialog = await screen.findByRole('alertdialog', {name: 'Dismiss this report?'});
    await user.click(within(dialog).getByRole('button', {name: 'Dismiss'}));

    expect(await screen.findByText('Someone else already resolved this')).toBeDefined();
    const decision = await screen.findByRole('region', {name: 'Decision'});
    expect(decision.textContent).toContain('Removed');
    expect(decision.textContent).toContain('Handled');
    expect(within(main()).queryByRole('button', {name: 'Dismiss…'})).toBeNull();
  });

  it('keeps a loaded case, and a decision being written, when fetching it again fails', async () => {
    const c = moderationCase(1);
    let failing = false;
    const {user, api, queryClient} = renderCase(c, {
      [CASE]: () => (failing ? problem(503, 'busy') : json(c))
    });
    await user.click(await screen.findByRole('button', {name: 'Dismiss…'}));
    const dialog = await screen.findByRole('alertdialog', {name: 'Dismiss this report?'});
    const field = within(dialog).getByRole('textbox', {name: 'Note (optional)'});
    await user.type(field, 'Not spam: a launch note.');
    failing = true;

    await act(async () => {
      await queryClient.refetchQueries({queryKey: moderationKeys.detail(c.id)});
      // The query tells the page on a zero-delay timer: let it render what it was told.
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(queryClient.getQueryState(moderationKeys.detail(c.id))?.status).toBe('error');
    expect(api.calls(CASE)).toHaveLength(2);
    // Behind the open dialog, the page is hidden from assistive technology.
    expect(
      screen.queryByRole('heading', {name: 'This report couldn’t be loaded', hidden: true})
    ).toBeNull();
    expect(
      screen.getByRole('heading', {level: 1, name: 'Report about a post', hidden: true})
    ).toBeDefined();
    expect(screen.getByRole('alertdialog', {name: 'Dismiss this report?'})).toBe(dialog);
    expect((field as HTMLTextAreaElement).value).toBe('Not spam: a launch note.');
  });

  it('says when a case couldn’t be loaded, offering to try again', async () => {
    const c = moderationCase(1);
    let failing = true;
    const {user} = renderCase(c, {[CASE]: () => (failing ? problem(503, 'busy') : json(c))});

    expect(
      await screen.findByRole('heading', {level: 1, name: 'This report couldn’t be loaded'})
    ).toBeDefined();
    failing = false;
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    expect(
      await screen.findByRole('heading', {level: 1, name: 'Report about a post'})
    ).toBeDefined();
  });

  it('shows a resolved case with its decision and no actions', async () => {
    renderCase(resolved(moderationCase(1), 'dismissed', 'Fine as it is.'));

    const decision = await screen.findByRole('region', {name: 'Decision'});
    expect(decision.textContent).toContain('Dismissed');
    expect(decision.textContent).toContain(formatDateTime('2027-01-05T10:00:00Z'));
    expect(decision.textContent).toContain('Fine as it is.');
    expect(within(main()).queryByRole('button', {name: 'Dismiss'})).toBeNull();
    expect(within(main()).queryByRole('button', {name: 'Remove…'})).toBeNull();
  });

  it('says when a case is not there to see', async () => {
    renderApp(`/moderation/${caseId(9)}`);

    expect(
      await screen.findByRole('heading', {level: 1, name: 'This report isn’t available'})
    ).toBeDefined();
    expect(screen.getByRole('link', {name: 'Go to Reports'}).getAttribute('href')).toBe(
      '/moderation'
    );
  });
});

describe('moderation case, across widths', () => {
  const SIDE = 'Decision and reports';
  const pageWidth = () =>
    document.querySelector<HTMLElement>('[data-page-width]')?.dataset.pageWidth;

  /** Whether `first` comes before `second` in the document, as reading and focus order go. */
  const comesBefore = (first: Node, second: Node) =>
    Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

  const headingsIn = (element: HTMLElement) =>
    within(element)
      .getAllByRole('heading', {level: 2})
      .map(heading => heading.textContent);

  it('puts the decision, the reasons and who reported it beside what was reported from 1280px', async () => {
    setScreenWidth(1280);
    renderCase(resolved(moderationCase(1), 'dismissed', 'Fine as it is.'));
    await screen.findByRole('heading', {level: 1, name: 'Report about a post'});

    expect(pageWidth()).toBe('columns');
    const reported = within(main()).getByRole('region', {name: 'What was reported'});
    const side = within(main()).getByRole('region', {name: SIDE});
    expect(side.contains(reported)).toBe(false);
    expect(comesBefore(reported, side)).toBe(true);
    expect(headingsIn(side)).toEqual(['Decision', 'Reasons', 'Who reported it']);
    // The breadcrumbs, then the page's one h1.
    const breadcrumbs = within(main()).getByRole('navigation', {name: 'Breadcrumbs'});
    const heading = screen.getByRole('heading', {level: 1, name: 'Report about a post'});
    expect(comesBefore(breadcrumbs, heading)).toBe(true);
    expect(screen.getAllByRole('heading', {level: 1})).toHaveLength(1);
  });

  it.each([390, 1024])(
    'stacks them after what was reported at %ipx, as they are nowhere else',
    async width => {
      setScreenWidth(width);
      renderCase(moderationCase(1));
      await screen.findByRole('heading', {level: 1, name: 'Report about a post'});

      const reported = within(main()).getByRole('region', {name: 'What was reported'});
      const side = within(main()).getByRole('region', {name: SIDE});
      expect(comesBefore(reported, side)).toBe(true);
      // An open case: no decision yet, and its buttons by the heading.
      expect(headingsIn(side)).toEqual(['Reasons', 'Who reported it']);
      expect(within(main()).getByRole('button', {name: 'Dismiss…'})).toBeDefined();
    }
  );
});
