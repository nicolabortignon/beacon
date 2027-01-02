import {
  type Comment,
  type CreateCommentRequest,
  IDEMPOTENCY_KEY_HEADER,
  type Post,
  serializeMention
} from '@beacon/core';
import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import {useState} from 'react';
import {describe, expect, it, vi} from 'vitest';
import {postKeys} from '../../../lib/posts';
import {clearAccountData, sessionQueryKey, watchForSignOut} from '../../../lib/session';
import {lastAnnouncement} from '../../../test/announcements';
import {EDITOR_LOADS} from '../../../test/editorLoads';
import {
  commentFixture,
  commentId,
  commentsPageFixture,
  reactionsFixture
} from '../../../test/engagementFixtures';
import {
  admin,
  design,
  member,
  owner,
  postFixture,
  sessionFor,
  summaryOf
} from '../../../test/fixtures';
import {
  json,
  type MockRequest,
  type MockRoutes,
  noContent,
  problem,
  reportRoutes
} from '../../../test/mockApi';
import {renderComponent} from '../../../test/renderComponent';
import {writeOverFetches} from '../cacheWrites';
import {commentAnchorId} from './anchors';
import {type CommentTarget, Comments} from './Comments';
import {commentKeys} from './commentsCache';
import {preloadCommentEditor} from './LazyCommentEditor';
import {type UnsentComment, unsentCommentKey} from './unsentComments';

await preloadCommentEditor();

const LIST = 'GET /api/v1/posts/:id/comments';
const CREATE = 'POST /api/v1/posts/:id/comments';
const REPLIES = 'GET /api/v1/comments/:id/replies';

const post = postFixture(1, {commentCount: 2, viewer: {canComment: true, canReact: true}});

/** The server's answer to a new comment: the reader's, numbered 90. */
function created({body}: MockRequest): Response {
  const {body: text, parentId = null} = body as CreateCommentRequest;
  return json(
    commentFixture(90, {
      body: text,
      parentId,
      author: summaryOf(owner),
      viewer: {canEdit: true, canDelete: true, canReply: true, canReact: true}
    }),
    {status: 201}
  );
}

/** The comments with a button that closes them (and opens them again), as a card's does. */
function Closable({post: shown}: {post: Post}) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(previous => !previous)}>
        {open ? 'Hide comments' : 'Show comments'}
      </button>
      {open && <Comments post={shown} />}
    </>
  );
}

function renderComments(
  routes: MockRoutes = {},
  shown: Post = post,
  {closable = false, target}: {closable?: boolean; target?: CommentTarget} = {}
) {
  const ui = closable ? <Closable post={shown} /> : <Comments post={shown} target={target} />;
  const rendered = renderComponent(ui, {
    routes: {
      [LIST]: () => json(commentsPageFixture([commentFixture(1), commentFixture(2)])),
      [CREATE]: created,
      ...routes
    }
  });
  rendered.queryClient.setQueryData(postKeys.detail(shown.id), shown);
  return {
    ...rendered,
    composer: () => screen.findByRole('textbox', {name: 'Write a comment'}, EDITOR_LOADS),
    commentCount: () => rendered.queryClient.getQueryData<Post>(postKeys.detail(shown.id))?.commentCount
  };
}

const commentList = () => screen.findByRole('list', {name: 'Comments'});

/** The text that describes `element`, through aria-describedby. */
function descriptionOf(element: Element): string {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map(id => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}
const bodies = (list: HTMLElement) =>
  within(list)
    .getAllByRole('listitem')
    .map(item => item.querySelector('p[dir="auto"]')?.textContent);

describe('Comments', () => {
  it('shows the latest comments oldest first, with earlier ones on request above them', async () => {
    const {api, user} = renderComments({
      [LIST]: ({url}) =>
        url.searchParams.get('before') === 'older'
          ? json(commentsPageFixture([commentFixture(1)], {total: 3}))
          : json(
              commentsPageFixture([commentFixture(2), commentFixture(3)], {
                olderCursor: 'older',
                total: 3
              })
            )
    });

    const list = await commentList();
    expect(bodies(list)).toEqual(['Comment number 2', 'Comment number 3']);
    await user.click(screen.getByRole('button', {name: 'View earlier comments'}));

    await waitFor(() =>
      expect(bodies(list)).toEqual(['Comment number 1', 'Comment number 2', 'Comment number 3'])
    );
    expect(screen.queryByRole('button', {name: 'View earlier comments'})).toBeNull();
    expect(api.calls(LIST)[1]?.url.searchParams.get('before')).toBe('older');
    // The button has gone, so focus goes to the earliest comment.
    const earliest = within(list).getAllByRole('listitem')[0]!;
    await waitFor(() =>
      expect(document.activeElement).toBe(within(earliest).getAllByRole('link')[0])
    );
  });

  it('shows who wrote each comment, when in Geist Mono, and its text as Beacon Markdown', async () => {
    renderComments({
      [LIST]: () =>
        json(
          commentsPageFixture([
            commentFixture(1, {
              author: summaryOf(admin),
              body: 'Well done, **everyone**!',
              createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
              editedAt: new Date().toISOString()
            })
          ])
        )
    });

    const item = within(await commentList()).getByRole('listitem');
    expect(within(item).getByRole('link', {name: 'Priya Raman'}).getAttribute('href')).toBe(
      `/people/${admin.id}`
    );
    const time = within(item).getByText('5 minutes ago');
    expect(time.tagName).toBe('TIME');
    expect(within(item).getByText('Edited')).toBeDefined();
    expect(within(item).getByText('everyone').tagName).toBe('STRONG');
  });

  it('shows a new comment at once, then as the server kept it', async () => {
    let answer: (response: Response) => void = () => {};
    const {api, user, composer, commentCount} = renderComments({
      [CREATE]: () =>
        new Promise<Response>(resolve => {
          answer = resolve;
        })
    });
    const box = await composer();

    await user.click(box);
    await user.keyboard('Congratulations!{Enter}');

    const list = await commentList();
    await waitFor(() =>
      expect(bodies(list)).toEqual(['Comment number 1', 'Comment number 2', 'Congratulations!'])
    );
    expect(within(list).getByText('Posting…')).toBeDefined();
    expect(box.textContent).toBe('');
    expect(commentCount()).toBe(3);
    const [request] = api.calls(CREATE);
    expect(request?.body).toEqual({body: 'Congratulations!', parentId: null});
    expect(request?.headers.get(IDEMPOTENCY_KEY_HEADER)).toMatch(/^[0-9a-f]{32}$/);

    expect(lastAnnouncement() ?? '').toBe('');
    answer(created(request!));

    await waitFor(() => expect(within(list).queryByText('Posting…')).toBeNull());
    expect(bodies(list)).toEqual(['Comment number 1', 'Comment number 2', 'Congratulations!']);
    expect(
      within(list).getByRole('button', {name: 'Actions for the comment by Maya Lindqvist'})
    ).toBeDefined();
    await waitFor(() => expect(lastAnnouncement()).toBe('Comment posted.'));
  });

  it('takes a refused comment away again, and gives its text back with the reason', async () => {
    const {user, composer, commentCount} = renderComments({
      [CREATE]: () => problem(409, 'group_archived')
    });
    const box = await composer();

    await user.click(box);
    await user.keyboard('Congratulations!{Enter}');

    expect(
      await screen.findByText(
        'Your comment wasn’t posted. The group has been archived, so nobody can comment in it.'
      )
    ).toBeDefined();
    expect(bodies(await commentList())).toEqual(['Comment number 1', 'Comment number 2']);
    expect(box.textContent).toBe('Congratulations!');
    expect(commentCount()).toBe(2);
    expect(descriptionOf(box)).toContain('Your comment wasn’t posted.');
  });

  it('keeps a new comment when a refresh that began before it lands', async () => {
    let gets = 0;
    let release: () => void = () => {};
    const page = () => json(commentsPageFixture([commentFixture(1), commentFixture(2)]));
    const {user, composer, queryClient, commentCount} = renderComments({
      [LIST]: () => {
        gets += 1;
        if (gets === 1) return page();
        return new Promise<Response>(resolve => {
          release = () => resolve(page());
        });
      }
    });
    const box = await composer();
    const list = await commentList();
    // The comments' regular refresh starts, and the server is slow to answer it.
    void queryClient.refetchQueries({queryKey: commentKeys.list(post.id)});
    await waitFor(() => expect(gets).toBe(2));

    await user.click(box);
    await user.keyboard('Congratulations!{Enter}');
    await waitFor(() => expect(within(list).queryByText('Posting…')).toBeNull());
    release();
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(bodies(list)).toEqual(['Comment number 1', 'Comment number 2', 'Congratulations!']);
    expect(commentCount()).toBe(3);
  });

  it('keeps a comment refused after its composer closed, and gives it back when it opens', async () => {
    let answer: (response: Response) => void = () => {};
    let fail = true;
    const {api, user, composer} = renderComments(
      {
        [CREATE]: request =>
          fail
            ? new Promise<Response>(resolve => {
                answer = resolve;
              })
            : created(request)
      },
      post,
      {closable: true}
    );

    await user.click(await composer());
    await user.keyboard('Congratulations!{Enter}');
    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    await user.click(screen.getByRole('button', {name: 'Hide comments'}));
    answer(new Response(null, {status: 503}));

    expect(
      await screen.findByText(
        /^Your comment wasn’t posted\. .+ Its text will be back when you next open the post’s comments\.$/
      )
    ).toBeDefined();
    fail = false;
    await user.click(screen.getByRole('button', {name: 'Show comments'}));
    const box = await composer();
    await waitFor(() => expect(box.textContent).toBe('Congratulations!'));
    expect(descriptionOf(box)).toContain('Your comment wasn’t posted.');

    // It may have been posted, so sending it again reuses its key.
    await user.click(box);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(2));
    const [first, second] = api.calls(CREATE);
    expect(second?.body).toEqual(first?.body);
    expect(second?.headers.get(IDEMPOTENCY_KEY_HEADER)).toBe(
      first?.headers.get(IDEMPOTENCY_KEY_HEADER)
    );
  });

  it('keeps nothing of a comment that fails after the reader has signed out', async () => {
    let answer: (response: Response) => void = () => {};
    const {api, user, composer, queryClient} = renderComments(
      {
        [CREATE]: () =>
          new Promise<Response>(resolve => {
            answer = resolve;
          })
      },
      post,
      {closable: true}
    );

    await user.click(await composer());
    await user.keyboard('Congratulations!{Enter}');
    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    await user.click(screen.getByRole('button', {name: 'Hide comments'}));
    clearAccountData(queryClient);
    answer(new Response(null, {status: 503}));
    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    await new Promise(resolve => setTimeout(resolve, 50));

    // Nothing of it is said or kept: whoever comes next mustn't see it.
    expect(screen.queryByText(/wasn’t posted/)).toBeNull();
    expect(queryClient.getQueryData(unsentCommentKey(post.id, null))).toBeUndefined();
  });

  it('signs the reader out when the server says their session has ended', async () => {
    const {user, composer, queryClient} = renderComments({
      [CREATE]: () => problem(401, 'unauthorized')
    });
    const signedOut = vi.fn();
    watchForSignOut(queryClient, signedOut);
    await waitFor(() => expect(queryClient.getQueryData(sessionQueryKey)).toBeDefined());

    await user.click(await composer());
    await user.keyboard('Congratulations!{Enter}');

    await waitFor(() => expect(signedOut).toHaveBeenCalledTimes(1));
  });

  it('gives kept text back only to the person who wrote it', async () => {
    const someoneElses: UnsentComment = {
      body: 'Not yours to see',
      error: 'Your comment wasn’t posted.',
      idempotencyKey: null,
      userId: admin.id
    };
    const {queryClient, user, composer} = renderComments({}, post, {closable: true});
    await composer();
    await user.click(screen.getByRole('button', {name: 'Hide comments'}));
    queryClient.setQueryData(unsentCommentKey(post.id, null), someoneElses);

    await user.click(screen.getByRole('button', {name: 'Show comments'}));

    const box = await composer();
    expect(box.textContent).toBe('');
    expect(screen.queryByText('Your comment wasn’t posted.')).toBeNull();
  });

  it('remembers the new key it took after the server refused a reused one', async () => {
    const answers: ((request: MockRequest) => Response)[] = [
      () =>
        problem(422, 'validation_failed', {
          errors: [{field: IDEMPOTENCY_KEY_HEADER, message: 'Already used for another comment.'}]
        }),
      () => new Response(null, {status: 503}),
      created
    ];
    const {api, user, composer} = renderComments({
      [CREATE]: request => answers[api.calls(CREATE).length - 1]!(request)
    });
    const box = await composer();

    await user.click(box);
    await user.keyboard('Congratulations!{Enter}');
    await screen.findByText(/^Your comment wasn’t posted\./);
    await user.keyboard('{Enter}');

    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(3));
    const [first, second, third] = api.calls(CREATE).map(call =>
      call.headers.get(IDEMPOTENCY_KEY_HEADER)
    );
    expect(second).not.toBe(first);
    expect(third).toBe(second);
  });

  it('keeps a key that may have posted, though a try with it is refused since', async () => {
    const answers = [() => new Response(null, {status: 503}), () => problem(429, 'rate_limited')];
    const {api, user, composer} = renderComments({
      [CREATE]: request => (answers[api.calls(CREATE).length - 1] ?? (() => created(request)))()
    });
    const box = await composer();

    await user.click(box);
    await user.keyboard('Congratulations!{Enter}');
    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    await screen.findByText(/^Your comment wasn’t posted\./);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(2));
    await screen.findByText(/^Your comment wasn’t posted\. You’re commenting quickly/);
    await user.keyboard('{Enter}');

    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(3));
    const keys = api.calls(CREATE).map(call => call.headers.get(IDEMPOTENCY_KEY_HEADER));
    expect(new Set(keys).size).toBe(1);
  });

  it('gives text that came back unsent to nobody else signed in since, even with the composer open', async () => {
    let answer: (response: Response) => void = () => {};
    const {api, user, composer, queryClient} = renderComments(
      {
        [CREATE]: () =>
          new Promise<Response>(resolve => {
            answer = resolve;
          })
      },
      post,
      {closable: true}
    );
    await user.click(await composer());
    await user.keyboard('Not for anyone else{Enter}');
    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    await user.click(screen.getByRole('button', {name: 'Hide comments'}));

    // Someone else signs in on this browser, and opens the same post's comments.
    queryClient.setQueryData(sessionQueryKey, sessionFor(admin));
    await user.click(screen.getByRole('button', {name: 'Show comments'}));
    const box = await composer();
    answer(new Response(null, {status: 503}));
    await new Promise(resolve => setTimeout(resolve, 50));

    expect(box.textContent).toBe('');
    expect(screen.queryByText(/wasn’t posted/)).toBeNull();
    expect(queryClient.getQueryData(unsentCommentKey(post.id, null))).toBeUndefined();
  });

  it('takes a refused comment away for good, though earlier comments were loading', async () => {
    let answerCreate: (response: Response) => void = () => {};
    let answerEarlier: (response: Response) => void = () => {};
    let earlierCalls = 0;
    const {api, user, composer} = renderComments({
      [LIST]: ({url}) => {
        if (url.searchParams.get('before') !== 'older') {
          return json(commentsPageFixture([commentFixture(2), commentFixture(3)], {olderCursor: 'older', total: 3}));
        }
        earlierCalls += 1;
        const page = () => json(commentsPageFixture([commentFixture(1)], {total: 3}));
        if (earlierCalls > 1) return page();
        return new Promise<Response>(resolve => {
          answerEarlier = () => resolve(page());
        });
      },
      [CREATE]: () =>
        new Promise<Response>(resolve => {
          answerCreate = resolve;
        })
    });
    const list = await commentList();
    await user.click(await composer());
    await user.keyboard('Congratulations!{Enter}');
    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    // Earlier comments are asked for while the new one is shown: that page load starts from it.
    await user.click(screen.getByRole('button', {name: 'View earlier comments'}));
    await waitFor(() => expect(earlierCalls).toBe(1));

    answerCreate(problem(409, 'group_archived'));
    await screen.findByText(/^Your comment wasn’t posted\./);
    answerEarlier(new Response(null));

    await waitFor(() =>
      expect(bodies(list)).toEqual(['Comment number 1', 'Comment number 2', 'Comment number 3'])
    );
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(within(list).queryByText('Posting…')).toBeNull();
  });

  it('keeps focus when something written meanwhile holds up the last earlier comments', async () => {
    let earlierCalls = 0;
    let answerEarlier: () => void = () => {};
    const {user, queryClient} = renderComments({
      [LIST]: ({url}) => {
        if (url.searchParams.get('before') !== 'older') {
          return json(commentsPageFixture([commentFixture(2), commentFixture(3)], {olderCursor: 'older', total: 3}));
        }
        earlierCalls += 1;
        const page = () => json(commentsPageFixture([commentFixture(1)], {total: 3}));
        if (earlierCalls > 1) return page();
        return new Promise<Response>(resolve => {
          answerEarlier = () => resolve(page());
        });
      }
    });
    const list = await commentList();
    await user.click(screen.getByRole('button', {name: 'View earlier comments'}));
    await waitFor(() => expect(earlierCalls).toBe(1));

    // A change lands while the page is loading: it's loaded again after it.
    await act(() => writeOverFetches(queryClient, [{queryKey: commentKeys.list(post.id)}], () => {}));
    answerEarlier();

    await waitFor(() =>
      expect(bodies(list)).toEqual(['Comment number 1', 'Comment number 2', 'Comment number 3'])
    );
    const earliest = within(list).getAllByRole('listitem')[0]!;
    await waitFor(() =>
      expect(document.activeElement).toBe(within(earliest).getAllByRole('link')[0])
    );
  });

  it('sends the same text again with the same key when the last try may have been posted', async () => {
    let fail = true;
    const {api, user, composer} = renderComments({
      [CREATE]: request => (fail ? new Response(null, {status: 503}) : created(request))
    });
    const box = await composer();

    await user.click(box);
    await user.keyboard('Congratulations!{Enter}');
    await screen.findByText(/^Your comment wasn’t posted\./);
    fail = false;
    await user.keyboard('{Enter}');

    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(2));
    const [first, second] = api.calls(CREATE);
    expect(second?.body).toEqual(first?.body);
    expect(second?.headers.get(IDEMPOTENCY_KEY_HEADER)).toBe(
      first?.headers.get(IDEMPOTENCY_KEY_HEADER)
    );
    await waitFor(() => expect(screen.queryByText(/^Your comment wasn’t posted\./)).toBeNull());
  });

  it('starts a new line with Shift+Enter, and sends with Enter', async () => {
    const {api, user, composer} = renderComments();
    const box = await composer();
    expect(descriptionOf(box)).toBe('Enter to send, Shift+Enter for a new line');

    await user.click(box);
    await user.keyboard('First line{Shift>}{Enter}{/Shift}second line{Enter}');

    await waitFor(() =>
      expect(api.calls(CREATE)[0]?.body).toEqual({body: 'First line\nsecond line', parentId: null})
    );
  });

  it('says what’s wrong before sending, as the post composer does', async () => {
    // Lexical tells pastes and drops apart by their classes, which jsdom lacks.
    vi.stubGlobal('ClipboardEvent', class ClipboardEvent extends Event {});
    vi.stubGlobal('DragEvent', class DragEvent extends Event {});
    const {api, user, composer} = renderComments();
    const box = await composer();

    await user.click(box);
    await user.keyboard('   {Enter}');
    expect(await screen.findByText('Write something first.')).toBeDefined();

    fireEvent.paste(box, {
      clipboardData: {
        types: ['text/plain'],
        files: [],
        getData: (type: string) => (type === 'text/plain' ? 'x'.repeat(8_001) : '')
      }
    });
    await waitFor(() => expect(box.textContent?.length).toBeGreaterThan(8_000));
    await user.keyboard('{Enter}');

    expect(
      await screen.findByText('Comments can be up to 8,000 characters; this one has 8,001.')
    ).toBeDefined();
    expect(api.calls(CREATE)).toHaveLength(0);
  });

  describe('for people who can’t comment', () => {
    const GROUP = 'GET /api/v1/groups/:id';
    const readOnly: Post = {...post, viewer: {...post.viewer, canComment: false}};

    it('says who can, with a link to the group', async () => {
      renderComments({[GROUP]: () => json(design)}, readOnly);

      const note = await screen.findByText(/can comment\.$/);
      expect(note.textContent).toBe('Only members of Design can comment.');
      expect(within(note).getByRole('link', {name: 'Design'}).getAttribute('href')).toBe(
        `/groups/${post.group.id}`
      );
      expect(screen.queryByRole('textbox')).toBeNull();
    });

    it('says nobody can once the group is archived', async () => {
      renderComments(
        {[GROUP]: () => json({...design, archivedAt: '2026-12-31T09:00:00Z'})},
        readOnly
      );

      expect(
        await screen.findByText('This group is archived, so nobody can comment.')
      ).toBeDefined();
      expect(screen.queryByText(/^Only members/)).toBeNull();
    });

    it('says nothing until it knows which, and only that they can’t if it can’t tell', async () => {
      let answer: (response: Response) => void = () => {};
      renderComments(
        {
          [GROUP]: () =>
            new Promise<Response>(resolve => {
              answer = resolve;
            })
        },
        readOnly
      );
      await commentList();
      expect(screen.queryByText(/can comment|can’t comment/)).toBeNull();

      answer(problem(404, 'not_found'));

      expect(await screen.findByText('You can’t comment on this post.')).toBeDefined();
    });
  });

  it('offers only what the server allows on each comment, and Report on others’', async () => {
    const {user, queryClient} = renderComments({
      [LIST]: () =>
        json(
          commentsPageFixture([
            commentFixture(1, {
              author: summaryOf(owner),
              viewer: {canEdit: true, canDelete: true, canReply: true, canReact: true}
            }),
            commentFixture(2, {author: summaryOf(admin), viewer: {canDelete: true}}),
            commentFixture(3)
          ])
        )
    });
    const [mine, moderated, readOnly] = within(await commentList()).getAllByRole('listitem');
    await waitFor(() => expect(queryClient.getQueryData(sessionQueryKey)).toBeDefined());
    const menuItems = () =>
      within(screen.getByRole('menu'))
        .getAllByRole('menuitem')
        .map(item => item.textContent);

    await user.click(
      within(mine!).getByRole('button', {name: 'Actions for the comment by Maya Lindqvist'})
    );
    await screen.findByRole('menu');
    expect(menuItems()).toEqual(['Edit', 'Delete…']);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(within(mine!).getByRole('button', {name: 'Reply to Maya Lindqvist'})).toBeDefined();
    expect(within(mine!).getByRole('button', {name: 'Like'})).toBeDefined();

    await user.click(
      within(moderated!).getByRole('button', {name: 'Actions for the comment by Priya Raman'})
    );
    await screen.findByRole('menu');
    expect(menuItems()).toEqual(['Delete…', 'Report…']);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(within(moderated!).queryByRole('button', {name: /^Reply/})).toBeNull();
    expect(within(moderated!).queryByRole('button', {name: 'Like'})).toBeNull();

    // Nothing the server allows, but it can be reported: the menu is there for that alone.
    expect(within(readOnly!).getAllByRole('button').map(button => button.ariaLabel)).toEqual([
      'Actions for the comment by Theo Mensah'
    ]);
    await user.click(within(readOnly!).getByRole('button'));
    await screen.findByRole('menu');
    expect(menuItems()).toEqual(['Report…']);
  });

  it('reports someone else’s comment, and returns to its menu', async () => {
    const {api, user} = renderComments({
      [LIST]: () => json(commentsPageFixture([commentFixture(1)])),
      ...reportRoutes()
    });
    const list = await commentList();

    await user.click(
      within(list).getByRole('button', {name: 'Actions for the comment by Theo Mensah'})
    );
    await user.click(await screen.findByRole('menuitem', {name: 'Report…'}));
    const dialog = await screen.findByRole('dialog', {name: 'Report this comment?'});
    await user.click(within(dialog).getByRole('radio', {name: 'Misinformation'}));
    await user.click(within(dialog).getByRole('button', {name: 'Report'}));

    expect(await screen.findByText('Report sent')).toBeDefined();
    expect(api.calls('POST /api/v1/comments/:id/report').map(call => [call.params.id, call.body])).toEqual([
      [commentId(1), {reason: 'misinformation'}]
    ]);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(list).getByRole('button', {name: 'Actions for the comment by Theo Mensah'})
      )
    );
  });

  it('calls a reply a reply when reporting it', async () => {
    const top = commentFixture(1, {author: summaryOf(owner), replyCount: 1});
    const {user} = renderComments({
      [LIST]: () => json(commentsPageFixture([top])),
      [REPLIES]: () => json({items: [commentFixture(2, {parentId: top.id})], nextCursor: null})
    });
    await user.click(await screen.findByRole('button', {name: 'View 1 reply'}));
    const replies = await screen.findByRole('list', {name: 'Replies to Maya Lindqvist'});

    await user.click(
      within(replies).getByRole('button', {name: 'Actions for the reply by Theo Mensah'})
    );
    await user.click(await screen.findByRole('menuitem', {name: 'Report…'}));

    expect(await screen.findByRole('dialog', {name: 'Report this reply?'})).toBeDefined();
  });

  it('deletes a comment only after the reader confirms, with its replies', async () => {
    const {api, user, commentCount} = renderComments({
      [LIST]: () =>
        json(
          commentsPageFixture([
            commentFixture(1, {replyCount: 1, viewer: {canDelete: true}}),
            commentFixture(2)
          ])
        ),
      'DELETE /api/v1/comments/:id': () => noContent()
    });
    const list = await commentList();

    await user.click(within(list).getAllByRole('button', {name: /^Actions for the comment/})[0]!);
    await user.click(await screen.findByRole('menuitem', {name: 'Delete…'}));
    const dialog = await screen.findByRole('alertdialog', {name: 'Delete this comment?'});
    expect(dialog.textContent).toContain('Its replies will be deleted too. You can’t undo this.');
    expect(api.calls('DELETE /api/v1/comments/:id')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', {name: 'Delete'}));

    await waitFor(() => expect(bodies(list)).toEqual(['Comment number 2']));
    expect(api.calls('DELETE /api/v1/comments/:id')[0]?.params.id).toBe(commentId(1));
    expect(commentCount()).toBe(0);
    expect(await screen.findByText('Comment deleted.')).toBeDefined();
    // Focus goes to the comment that took its place.
    const next = within(list).getByRole('listitem');
    await waitFor(() => expect(document.activeElement).toBe(within(next).getAllByRole('link')[0]));
  });

  it('takes away a comment that was deleted already, when asked to delete it', async () => {
    const {user, commentCount} = renderComments({
      [LIST]: () =>
        json(commentsPageFixture([commentFixture(1, {viewer: {canDelete: true}}), commentFixture(2)])),
      'DELETE /api/v1/comments/:id': () => problem(404, 'not_found')
    });
    const list = await commentList();

    await user.click(within(list).getAllByRole('button', {name: /^Actions for the comment/})[0]!);
    await user.click(await screen.findByRole('menuitem', {name: 'Delete…'}));
    const dialog = await screen.findByRole('alertdialog', {name: 'Delete this comment?'});
    await user.click(within(dialog).getByRole('button', {name: 'Delete'}));

    await waitFor(() => expect(bodies(list)).toEqual(['Comment number 2']));
    expect(commentCount()).toBe(1);
    expect(await screen.findByText('The comment had been deleted already.')).toBeDefined();
  });

  it('edits a comment in place', async () => {
    const {api, user} = renderComments({
      [LIST]: () =>
        json(commentsPageFixture([commentFixture(1, {body: 'Hello', viewer: {canEdit: true}})])),
      'PATCH /api/v1/comments/:id': ({body}) =>
        json(
          commentFixture(1, {
            ...(body as {body: string}),
            editedAt: new Date().toISOString(),
            viewer: {canEdit: true}
          })
        )
    });
    const list = await commentList();

    await user.click(within(list).getByRole('button', {name: /^Actions for the comment/}));
    await user.click(await screen.findByRole('menuitem', {name: 'Edit'}));
    const editor = await within(list).findByRole('textbox', {name: 'Edit comment'}, EDITOR_LOADS);
    expect(descriptionOf(editor)).toBe('Enter to save, Shift+Enter for a new line');
    await waitFor(() => expect(document.activeElement).toBe(editor));
    await user.keyboard(' again{Enter}');

    await waitFor(() =>
      expect(within(list).queryByRole('textbox', {name: 'Edit comment'})).toBeNull()
    );
    expect(api.calls('PATCH /api/v1/comments/:id')[0]?.body).toEqual({body: 'Hello again'});
    expect(bodies(list)).toEqual(['Hello again']);
    expect(within(list).getByText('Edited')).toBeDefined();
  });

  it('opens a thread’s replies, and replies to the comment', async () => {
    const top = commentFixture(1, {replyCount: 2, viewer: {canReply: true}});
    const {api, user} = renderComments({
      [LIST]: () => json(commentsPageFixture([top])),
      [REPLIES]: () =>
        json({
          items: [
            commentFixture(2, {parentId: top.id, author: summaryOf(admin)}),
            commentFixture(3, {parentId: top.id})
          ],
          nextCursor: null
        })
    });
    const list = await commentList();

    const toggle = within(list).getByRole('button', {name: 'View 2 replies'});
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await user.click(toggle);
    const replies = await screen.findByRole('list', {name: 'Replies to Theo Mensah'});
    expect(bodies(replies)).toEqual(['Comment number 2', 'Comment number 3']);
    expect(api.calls(REPLIES)[0]?.params.id).toBe(top.id);
    // The same button hides them again, so focus stays on it.
    expect(toggle.textContent).toBe('Hide replies');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(toggle);

    await user.click(within(list).getAllByRole('button', {name: 'Reply to Theo Mensah'})[0]!);
    const box = await screen.findByRole('textbox', {name: 'Write a reply'}, EDITOR_LOADS);
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect(box.textContent).toBe('');
    await user.keyboard('Agreed{Enter}');

    await waitFor(() =>
      expect(api.calls(CREATE)[0]?.body).toEqual({body: 'Agreed', parentId: top.id})
    );
    await waitFor(() =>
      expect(bodies(replies)).toEqual(['Comment number 2', 'Comment number 3', 'Agreed'])
    );
  });

  it('refreshes an open thread’s replies every minute, as it does the comments', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const top = commentFixture(1, {replyCount: 1});
      const {api, user} = renderComments({
        [LIST]: () => json(commentsPageFixture([top])),
        [REPLIES]: () => json({items: [commentFixture(2, {parentId: top.id})], nextCursor: null})
      });
      await user.click(await screen.findByRole('button', {name: 'View 1 reply'}));
      await screen.findByRole('list', {name: 'Replies to Theo Mensah'});
      expect(api.calls(REPLIES)).toHaveLength(1);

      await act(() => vi.advanceTimersByTimeAsync(60_000));

      await waitFor(() => expect(api.calls(REPLIES)).toHaveLength(2));
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows more of a thread on request, then focuses the first reply it brought', async () => {
    const top = commentFixture(1, {replyCount: 3});
    const {user} = renderComments({
      [LIST]: () => json(commentsPageFixture([top])),
      [REPLIES]: ({url}) =>
        url.searchParams.get('cursor') === 'more'
          ? json({items: [commentFixture(4, {parentId: top.id})], nextCursor: null})
          : json({
              items: [commentFixture(2, {parentId: top.id}), commentFixture(3, {parentId: top.id})],
              nextCursor: 'more'
            })
    });
    await user.click(await screen.findByRole('button', {name: 'View 3 replies'}));
    const replies = await screen.findByRole('list', {name: 'Replies to Theo Mensah'});

    await user.click(screen.getByRole('button', {name: 'View more replies'}));

    await waitFor(() =>
      expect(bodies(replies)).toEqual(['Comment number 2', 'Comment number 3', 'Comment number 4'])
    );
    expect(screen.queryByRole('button', {name: 'View more replies'})).toBeNull();
    const brought = within(replies).getAllByRole('listitem')[2]!;
    await waitFor(() =>
      expect(document.activeElement).toBe(within(brought).getAllByRole('link')[0])
    );
  });

  it('answers a reply in its thread, mentioning the person answered', async () => {
    const top = commentFixture(1, {replyCount: 1, viewer: {canReply: true}});
    const reply = commentFixture(2, {
      parentId: top.id,
      author: summaryOf(admin),
      viewer: {canReply: true}
    });
    const {api, user} = renderComments({
      [LIST]: () => json(commentsPageFixture([top])),
      [REPLIES]: () => json({items: [reply], nextCursor: null})
    });

    await user.click(await screen.findByRole('button', {name: 'View 1 reply'}));
    await user.click(await screen.findByRole('button', {name: 'Reply to Priya Raman'}));

    const box = await screen.findByRole('textbox', {name: 'Write a reply'}, EDITOR_LOADS);
    await waitFor(() => expect(box.textContent).toBe('@Priya Raman '));
    await waitFor(() => expect(document.activeElement).toBe(box));
    await user.keyboard('thanks!{Enter}');

    await waitFor(() =>
      expect(api.calls(CREATE)[0]?.body).toEqual({
        body: `${serializeMention('Priya Raman', admin.id)} thanks!`,
        parentId: top.id
      })
    );
  });

  it('adds the mention to a reply already being written', async () => {
    const top = commentFixture(1, {replyCount: 2, viewer: {canReply: true}});
    const replies: Comment[] = [
      commentFixture(2, {parentId: top.id, author: summaryOf(admin), viewer: {canReply: true}}),
      commentFixture(3, {parentId: top.id, author: summaryOf(member), viewer: {canReply: true}})
    ];
    const {api, user} = renderComments({
      [LIST]: () => json(commentsPageFixture([top])),
      [REPLIES]: () => json({items: replies, nextCursor: null})
    });

    await user.click(await screen.findByRole('button', {name: 'View 2 replies'}));
    await user.click(await screen.findByRole('button', {name: 'Reply to Priya Raman'}));
    const box = await screen.findByRole('textbox', {name: 'Write a reply'}, EDITOR_LOADS);
    await waitFor(() => expect(document.activeElement).toBe(box));
    await user.keyboard('Both of you:');
    const thread = await screen.findByRole('list', {name: 'Replies to Theo Mensah'});
    await user.click(within(thread).getByRole('button', {name: 'Reply to Theo Mensah'}));

    await waitFor(() => expect(box.textContent).toBe('@Priya Raman Both of you: @Theo Mensah '));
    await waitFor(() => expect(document.activeElement).toBe(box));
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(api.calls(CREATE)[0]?.body).toEqual({
        body: `${serializeMention('Priya Raman', admin.id)} Both of you: ${serializeMention(
          'Theo Mensah',
          member.id
        )}`,
        parentId: top.id
      })
    );
  });

  it('reacts to a comment at once', async () => {
    const {api, user} = renderComments({
      [LIST]: () =>
        json(
          commentsPageFixture([
            commentFixture(1, {reactions: reactionsFixture({love: 1}), viewer: {canReact: true}})
          ])
        ),
      'PUT /api/v1/comments/:id/reaction': () =>
        json(reactionsFixture({love: 1, like: 1}, 'like'))
    });
    const item = within(await commentList()).getByRole('listitem');

    await user.click(within(item).getByRole('button', {name: 'Like'}));

    expect(
      within(item).getByRole('button', {name: '2 reactions: Like and Love'})
    ).toBeDefined();
    await waitFor(() =>
      expect(api.calls('PUT /api/v1/comments/:id/reaction')[0]?.params.id).toBe(commentId(1))
    );
  });
});

describe('a comment a link points to', () => {
  const MISSING = 'That comment was deleted or is further back in the conversation.';

  /** Resolves when `release` is called: an answer still on its way. */
  function held() {
    let release: () => void = () => {};
    const until = new Promise<void>(resolve => {
      release = resolve;
    });
    return {until, release};
  }

  /** Comments a page at a time: `comments[0]` is the latest page, each after it an earlier one. */
  function pagesOf(comments: Comment[][]) {
    return ({url}: MockRequest) => {
      const page = Number(url.searchParams.get('before') ?? 0);
      return json(
        commentsPageFixture(comments[page] ?? [], {
          olderCursor: page + 1 < comments.length ? String(page + 1) : null
        })
      );
    };
  }

  it('loads earlier comments until it’s there, then brings it into view and focuses it', async () => {
    const target = commentFixture(1);
    const {api} = renderComments(
      {[LIST]: pagesOf([[commentFixture(3), commentFixture(4)], [target, commentFixture(2)]])},
      post,
      {target: {commentId: target.id}}
    );

    await waitFor(() => expect(document.activeElement?.id).toBe(commentAnchorId(target.id)));
    expect(document.activeElement?.textContent).toContain('Comment number 1');
    // Named for screen readers by who wrote it.
    expect(screen.getByRole('listitem', {name: 'Theo Mensah'})).toBe(document.activeElement);
    expect(api.calls(LIST)).toHaveLength(2);
  });

  it('opens the thread a reply is in, loading more of it until the reply is there', async () => {
    const top = commentFixture(1, {replyCount: 3});
    const reply = commentFixture(4, {parentId: top.id});
    const {api} = renderComments(
      {
        [LIST]: () => json(commentsPageFixture([top])),
        [REPLIES]: ({url}) =>
          url.searchParams.get('cursor') === 'more'
            ? json({items: [reply], nextCursor: null})
            : json({
                items: [commentFixture(2, {parentId: top.id}), commentFixture(3, {parentId: top.id})],
                nextCursor: 'more'
              })
      },
      post,
      {target: {commentId: top.id, replyId: reply.id}}
    );

    await waitFor(() => expect(document.activeElement?.id).toBe(commentAnchorId(reply.id)));
    expect(screen.getByRole('button', {name: 'Hide replies'}).getAttribute('aria-expanded')).toBe(
      'true'
    );
    expect(api.calls(REPLIES)).toHaveLength(2);
  });

  it('stops looking after ten more pages, and says so', async () => {
    const pages = Array.from({length: 15}, (_, page) => [commentFixture(100 - page)]);
    const {api} = renderComments({[LIST]: pagesOf(pages)}, post, {
      target: {commentId: commentId(1)}
    });

    const note = await screen.findByText(MISSING);
    expect(api.calls(LIST)).toHaveLength(11);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(api.calls(LIST)).toHaveLength(11);
    expect(screen.getByRole('button', {name: 'View earlier comments'})).toBeDefined();
    // Focus goes to the note instead, so screen readers hear why.
    await waitFor(() => expect(document.activeElement).toBe(note));
  });

  it('says so when a reply isn’t in its thread', async () => {
    const top = commentFixture(1, {replyCount: 1});
    renderComments(
      {
        [LIST]: () => json(commentsPageFixture([top])),
        [REPLIES]: () => json({items: [commentFixture(2, {parentId: top.id})], nextCursor: null})
      },
      post,
      {target: {commentId: top.id, replyId: commentId(9)}}
    );

    expect(await screen.findByText(MISSING)).toBeDefined();
    expect(screen.getByRole('list', {name: 'Replies to Theo Mensah'})).toBeDefined();
  });

  it('leaves focus alone if the reader has moved on before the comment arrives', async () => {
    const target = commentFixture(1);
    const comments = held();
    const {user} = renderComments(
      {
        [LIST]: async () => {
          await comments.until;
          return json(commentsPageFixture([target]));
        }
      },
      post,
      {target: {commentId: target.id}}
    );
    const box = await screen.findByRole('textbox', {name: 'Write a comment'}, EDITOR_LOADS);
    await user.click(box);

    comments.release();

    await screen.findByRole('list', {name: 'Comments'});
    await new Promise(resolve => requestAnimationFrame(resolve));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(document.activeElement).toBe(box);
  });

  it('focuses it only once, however often the comments are refreshed', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const target = commentFixture(2);
      const {api, user} = renderComments(
        {[LIST]: () => json(commentsPageFixture([commentFixture(1), target]))},
        post,
        {target: {commentId: target.id}}
      );
      await waitFor(() => expect(document.activeElement?.id).toBe(commentAnchorId(target.id)));
      await user.click(await screen.findByRole('textbox', {name: 'Write a comment'}, EDITOR_LOADS));

      await act(() => vi.advanceTimersByTimeAsync(60_000));

      await waitFor(() => expect(api.calls(LIST)).toHaveLength(2));
      expect(document.activeElement?.getAttribute('role')).toBe('textbox');
    } finally {
      vi.useRealTimers();
    }
  });
});
