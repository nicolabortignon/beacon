import {screen, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {postKeys} from '../../../lib/posts';
import {
  commentFixture,
  commentsPageFixture,
  reactionsFixture
} from '../../../test/engagementFixtures';
import {admin, postFixture, summaryOf} from '../../../test/fixtures';
import {json} from '../../../test/mockApi';
import {renderComponent} from '../../../test/renderComponent';
import {Comments} from './Comments';
import {REMOVED_COMMENT_TEXT} from './RemovedComment';

const LIST = 'GET /api/v1/posts/:id/comments';
const REPLIES = 'GET /api/v1/comments/:id/replies';

const post = postFixture(1, {commentCount: 3, viewer: {canComment: true, canReact: true}});

/** Comment 1 as the server lists it once a moderator removed it: its tombstone. */
const tombstone = commentFixture(1, {
  body: '',
  replyCount: 2,
  removedByModerator: true
});

function renderThread(items = [tombstone, commentFixture(4, {viewer: {canReply: true}})]) {
  const rendered = renderComponent(<Comments post={post} />, {
    routes: {
      [LIST]: () => json(commentsPageFixture(items)),
      [REPLIES]: () =>
        json({
          items: [
            commentFixture(2, {
              parentId: tombstone.id,
              author: summaryOf(admin),
              reactions: reactionsFixture({like: 1}),
              viewer: {canReact: true}
            }),
            commentFixture(3, {parentId: tombstone.id})
          ],
          nextCursor: null
        })
    }
  });
  rendered.queryClient.setQueryData(postKeys.detail(post.id), post);
  return rendered;
}

describe('a comment a moderator removed', () => {
  it('stays in its place, saying so, with its author and time and nothing to do', async () => {
    renderThread();
    const list = await screen.findByRole('list', {name: 'Comments'});
    const [removed, next] = within(list).getAllByRole('listitem');

    expect(removed!.textContent).toContain(REMOVED_COMMENT_TEXT);
    expect(REMOVED_COMMENT_TEXT).toBe('Removed by a moderator');
    // Read as "Theo Mensah, <when>: Removed by a moderator".
    const author = within(removed!).getByRole('link', {name: 'Theo Mensah'});
    expect(author.getAttribute('href')).toBe(`/people/${tombstone.author.id}`);
    expect(removed!.textContent).toMatch(/^.*Theo Mensah, .+:Removed by a moderator/);
    // Inside the name's paragraph, the hidden time is inline: a div there is invalid HTML.
    expect(author.closest('p')?.querySelector('div')).toBeNull();
    expect(removed!.querySelector(`time[datetime="${tombstone.createdAt}"]`)).not.toBeNull();
    // No menu, reactions or Reply (the thread's "View 2 replies" is under it, not on it), and
    // none of its words.
    const own = removed!.firstElementChild as HTMLElement;
    expect(within(own).queryAllByRole('button')).toEqual([]);
    expect(within(removed!).getByRole('button', {name: 'View 2 replies'})).toBeDefined();
    expect(removed!.querySelector('p[dir="auto"]')).toBeNull();
    // The comment after it is as ever.
    expect(within(next!).getByRole('button', {name: 'Reply to Theo Mensah'})).toBeDefined();
  });

  it('keeps its replies under it, which can’t be answered in its thread', async () => {
    const {user} = renderThread();
    const list = await screen.findByRole('list', {name: 'Comments'});

    await user.click(within(list).getByRole('button', {name: 'View 2 replies'}));
    const replies = await screen.findByRole('list', {name: 'Replies to Theo Mensah'});

    const items = within(replies).getAllByRole('listitem');
    expect(items.map(item => item.querySelector('p[dir="auto"]')?.textContent)).toEqual([
      'Comment number 2',
      'Comment number 3'
    ]);
    expect(within(replies).queryByRole('button', {name: /Reply to/})).toBeNull();
  });

  it('shows a removed reply as a tombstone in its thread', async () => {
    const top = commentFixture(5, {replyCount: 1});
    const {user} = renderComponent(<Comments post={post} />, {
      routes: {
        [LIST]: () => json(commentsPageFixture([top])),
        [REPLIES]: () =>
          json({
            items: [commentFixture(6, {parentId: top.id, body: '', removedByModerator: true})],
            nextCursor: null
          })
      }
    });
    const list = await screen.findByRole('list', {name: 'Comments'});

    await user.click(within(list).getByRole('button', {name: 'View 1 reply'}));
    const replies = await screen.findByRole('list', {name: 'Replies to Theo Mensah'});

    expect(within(replies).getByText(REMOVED_COMMENT_TEXT)).toBeDefined();
  });
});
