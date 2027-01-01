import {screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {admin, design, groupRefOf, owner, postFixture, sessionFor, summaryOf} from '../test/fixtures';
import {json, type MockRequest} from '../test/mockApi';
import {renderComponent} from '../test/renderComponent';
import {postKeys} from './posts';
import {sessionQueryKey} from './session';
import {sendNewPost, unsentPostsKey} from './unsent';

const created = ({body}: MockRequest) =>
  json(
    postFixture(50, {
      body: (body as {body: string}).body,
      author: summaryOf(owner),
      group: groupRefOf(design)
    }),
    {status: 201}
  );

describe('sendNewPost', () => {
  it('knows its post however the server trimmed it, next line (U+0085) included', async () => {
    const {queryClient} = renderComponent(<div />, {
      routes: {
        // As the server stores it: trimmed of Unicode white space at both ends.
        'POST /api/v1/groups/:id/posts': ({body}: MockRequest) =>
          json(
            postFixture(50, {
              body: (body as {body: string}).body.replace(/^[\s\u0085]+|[\s\u0085]+$/g, ''),
              author: summaryOf(owner),
              group: groupRefOf(design)
            }),
            {status: 201}
          )
      }
    });
    queryClient.setQueryData(sessionQueryKey, sessionFor(owner));

    const post = await sendNewPost(queryClient, {
      group: groupRefOf(design),
      author: summaryOf(owner),
      body: '\u0085Launch day!\u0085'
    });

    expect(post?.body).toBe('Launch day!');
    expect(queryClient.getQueryData(unsentPostsKey)).toEqual([]);
    expect(await screen.findByText('Posted in Design.')).toBeDefined();
  });

  it('keeps a post out of the next person’s feeds and toasts if they signed in meanwhile', async () => {
    let answer: (response: Response) => void = () => {};
    const {queryClient} = renderComponent(<div />, {
      routes: {
        'POST /api/v1/groups/:id/posts': request =>
          new Promise<Response>(resolve => {
            answer = response => resolve(response);
          }).then(() => created(request))
      }
    });
    queryClient.setQueryData(sessionQueryKey, sessionFor(owner));
    const sending = sendNewPost(queryClient, {
      group: groupRefOf(design),
      author: summaryOf(owner),
      body: 'Launch day!'
    });
    await new Promise(resolve => setTimeout(resolve, 0));

    // Someone else signs in on this browser before the answer comes.
    queryClient.clear();
    queryClient.setQueryData(sessionQueryKey, sessionFor(admin));
    answer(new Response(null));

    expect(await sending).toBeNull();
    expect(queryClient.getQueryData(postKeys.detail(postFixture(50).id))).toBeUndefined();
    expect(queryClient.getQueryData(unsentPostsKey) ?? []).toEqual([]);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(screen.queryByText('Posted in Design.')).toBeNull();
  });
});
