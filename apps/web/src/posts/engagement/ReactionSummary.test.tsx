import type {ReactionSummary, Reactor} from '@beacon/core';
// The style macro's functions, called as plain functions, name the classes a macro call would make.
import {css, style} from '@react-spectrum/s2/style';
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {admin, colleagues, member, owner, summaryOf} from '../../test/fixtures';
import {json, personPhoto, problem, withPhoto} from '../../test/mockApi';
import {renderComponent} from '../../test/renderComponent';
import {hitArea} from '../../ui/hitArea';
import {ReactionSummaryButton} from './ReactionSummary';
import {noReactions} from './reactions';

const POST = '0190a5d3-0000-7000-c000-000000000001';
const REACTIONS = 'GET /api/v1/posts/:id/reactions';

const mixed: ReactionSummary = {
  counts: {like: 3, love: 2, celebrate: 1, thanks: 0, insightful: 0, funny: 0, sad: 1},
  total: 7,
  viewerReaction: null
};

// The classes a style sets, without the marker each style() call adds for itself.
function classesOf(styles: string): string[] {
  return styles.split(' ').filter(name => name !== '' && !name.startsWith('-macro-static-'));
}

function reactor(user: typeof owner, type: Reactor['type']): Reactor {
  return {user: summaryOf(user), type, reactedAt: '2026-12-30T10:00:00Z'};
}

describe('ReactionSummaryButton', () => {
  it('shows nothing until someone reacts', () => {
    const {container} = renderComponent(
      <ReactionSummaryButton target={{kind: 'post', id: POST}} summary={noReactions()} />
    );

    expect(container.textContent).toBe('');
  });

  it('shows the three most used reactions and the total', () => {
    renderComponent(<ReactionSummaryButton target={{kind: 'post', id: POST}} summary={mixed} />);

    const button = screen.getByRole('button', {name: '7 reactions: Like, Love and Celebrate'});
    expect(button.textContent).toBe('👍❤️🎉7');
  });

  it('puts the last people to react between the emoji and the count, with no “+N”', () => {
    const people = [withPhoto(summaryOf(owner), 1), summaryOf(admin), summaryOf(member)];
    renderComponent(
      <ReactionSummaryButton
        target={{kind: 'post', id: POST}}
        summary={{...mixed, total: 14}}
        people={people}
      />
    );

    // Its name stays the counts': the faces repeat the top of the list it opens.
    const button = screen.getByRole('button', {name: '14 reactions: Like, Love and Celebrate'});
    const [emoji, faces, total] = Array.from(button.children);
    expect(emoji?.textContent).toBe('👍❤️🎉');
    expect(faces?.getAttribute('aria-hidden')).toBe('true');
    expect(total?.textContent).toBe('14');
    // Maya's photo (over her initial while it loads), then Priya's and Theo's initials.
    const group = faces?.querySelector('[role="group"]');
    expect(
      Array.from(group?.children ?? []).map(
        person => person.querySelector('img')?.getAttribute('src') ?? person.textContent
      )
    ).toEqual([personPhoto(1).thumb, 'P', 'T']);
    expect(within(button).queryByText(/^\+\d+$/)).toBeNull();
  });

  it('has no faces without people, as under a comment', () => {
    renderComponent(
      <ReactionSummaryButton target={{kind: 'comment', id: POST}} summary={mixed} size="S" />
    );

    const button = screen.getByRole('button', {name: '7 reactions: Like, Love and Celebrate'});
    expect(button.querySelector('[role="group"]')).toBeNull();
    expect(button.textContent).toBe('👍❤️🎉7');
  });

  it('gives the faces’ rings its hover fill while hovered', async () => {
    const {user} = renderComponent(
      <ReactionSummaryButton
        target={{kind: 'post', id: POST}}
        summary={mixed}
        people={[summaryOf(admin)]}
      />
    );
    const button = screen.getByRole('button', {name: /7 reactions/});
    // S2's avatars draw their rings in the colour of what they sit on, `--s2-container-bg`.
    const ringColour = classesOf(
      style({'--s2-container-bg': {type: 'backgroundColor', value: 'gray-100'}})
    );
    expect(button.className.split(' ')).not.toEqual(expect.arrayContaining(ringColour));

    await user.hover(button);

    expect(button.className.split(' ')).toEqual(expect.arrayContaining(ringColour));
    expect(button.className.split(' ')).toEqual(
      expect.arrayContaining(classesOf(style({backgroundColor: 'gray-100'})))
    );
  });

  it('can be pressed over 24px square, 44px on touch (40px beside a comment’s buttons)', () => {
    renderComponent(
      <>
        <ReactionSummaryButton target={{kind: 'post', id: POST}} summary={mixed} />
        <ReactionSummaryButton size="S" target={{kind: 'comment', id: POST}} summary={mixed} />
      </>
    );

    const [onPost, onComment] = screen
      .getAllByRole('button', {name: /7 reactions/})
      .map(button => button.className.split(' '));
    // ui/hitArea.test.ts: the area is a pseudo-element centred on the pill, which is its box.
    expect(onPost).toContain(css(hitArea(24, 44)));
    expect(onComment).toContain(css(hitArea(24, 40)));
    for (const classes of [onPost, onComment]) {
      expect(classes).toEqual(expect.arrayContaining(classesOf(style({position: 'relative'}))));
    }
  });

  it('opens “Who reacted”, with everyone first and a tab for each reaction used', async () => {
    const {api, user} = renderComponent(
      <ReactionSummaryButton target={{kind: 'post', id: POST}} summary={mixed} />,
      {
        routes: {
          [REACTIONS]: ({url}) =>
            json({
              items:
                url.searchParams.get('type') === 'love'
                  ? [reactor(admin, 'love')]
                  : [reactor(owner, 'like'), reactor(admin, 'love'), reactor(member, 'sad')],
              nextCursor: null
            })
        }
      }
    );

    await user.click(screen.getByRole('button', {name: /7 reactions/}));

    const dialog = await screen.findByRole('dialog', {name: 'Who reacted'});
    const tabs = within(dialog).getAllByRole('tab');
    expect(tabs.map(tab => tab.getAttribute('aria-label'))).toEqual([
      'All, 7',
      'Like, 3',
      'Love, 2',
      'Celebrate, 1',
      'Sad, 1'
    ]);
    const everyone = await within(dialog).findByRole('list', {name: 'People who reacted'});
    expect(within(everyone).getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'MLMaya LindqvistChief Operating Officer · Operations👍',
      'PRPriya RamanPeople Partner · People❤️',
      'TMTheo MensahSoftware Engineer · Engineering😢'
    ]);
    expect(within(everyone).getByRole('img', {name: 'Love'})).toBeDefined();
    expect(within(everyone).getByRole('link', {name: 'Priya Raman'}).getAttribute('href')).toBe(
      `/people/${admin.id}`
    );
    expect(api.calls(REACTIONS)[0]?.url.searchParams.has('type')).toBe(false);

    await user.click(within(dialog).getByRole('tab', {name: 'Love, 2'}));

    const loves = await within(dialog).findByRole('list', {name: 'People who reacted with Love'});
    expect(within(loves).getAllByRole('listitem')).toHaveLength(1);
    expect(api.calls(REACTIONS).at(-1)?.url.searchParams.get('type')).toBe('love');
  });

  it('loads more people a page at a time', async () => {
    const reactors = (people: ReturnType<typeof colleagues>) =>
      people.map(person => ({user: person, type: 'like', reactedAt: '2026-12-30T10:00:00Z'}));
    const {api, user} = renderComponent(
      <ReactionSummaryButton target={{kind: 'comment', id: POST}} summary={mixed} />,
      {
        routes: {
          'GET /api/v1/comments/:id/reactions': ({url}) =>
            url.searchParams.get('cursor') === 'page-2'
              ? json({items: reactors(colleagues(1, 200)), nextCursor: null})
              : json({items: reactors(colleagues(2, 100)), nextCursor: 'page-2'})
        }
      }
    );

    await user.click(screen.getByRole('button', {name: /7 reactions/}));
    const list = await screen.findByRole('list', {name: 'People who reacted'});
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    await user.click(screen.getByRole('button', {name: 'Show more'}));

    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(3));
    expect(screen.queryByRole('button', {name: 'Show more'})).toBeNull();
    expect(api.calls('GET /api/v1/comments/:id/reactions')).toHaveLength(2);
  });

  it('says when the list couldn’t be loaded, and tries again', async () => {
    let fail = true;
    const {user} = renderComponent(
      <ReactionSummaryButton target={{kind: 'post', id: POST}} summary={mixed} />,
      {
        routes: {
          [REACTIONS]: () =>
            fail
              ? problem(404, 'not_found')
              : json({items: [reactor(owner, 'like')], nextCursor: null})
        }
      }
    );

    await user.click(screen.getByRole('button', {name: /7 reactions/}));

    expect(await screen.findByText('This list couldn’t be loaded')).toBeDefined();
    fail = false;
    await user.click(screen.getByRole('button', {name: 'Try again'}));
    expect(await screen.findByRole('link', {name: 'Maya Lindqvist'})).toBeDefined();
  });
});
