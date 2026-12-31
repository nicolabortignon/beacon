import {screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {design, groupRefOf, owner, postFixture, summaryOf} from '../test/fixtures';
import {json, type MockRequest} from '../test/mockApi';
import {renderComponent} from '../test/renderComponent';
import {sendNewPost, unsentPostsKey} from './unsent';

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

    const post = await sendNewPost(queryClient, {
      group: groupRefOf(design),
      author: summaryOf(owner),
      body: '\u0085Launch day!\u0085'
    });

    expect(post?.body).toBe('Launch day!');
    expect(queryClient.getQueryData(unsentPostsKey)).toEqual([]);
    expect(await screen.findByText('Posted in Design.')).toBeDefined();
  });
});
