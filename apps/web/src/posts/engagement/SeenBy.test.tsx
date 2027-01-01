import {screen, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {admin, summaryOf} from '../../test/fixtures';
import {json} from '../../test/mockApi';
import {renderComponent} from '../../test/renderComponent';
import {SeenBy} from './SeenBy';

const POST = '0190a5d3-0000-7000-c000-000000000001';

describe('SeenBy', () => {
  it('is plain text for readers who can’t see who', () => {
    renderComponent(<SeenBy postId={POST} count={3} canSeeList={false} />);

    expect(screen.getByText('Seen by 3').tagName).toBe('SPAN');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('opens the list of who has seen the post, for those allowed', async () => {
    const {api, user} = renderComponent(<SeenBy postId={POST} count={1} canSeeList />, {
      routes: {
        'GET /api/v1/posts/:id/seen-by': () =>
          json({
            items: [{user: summaryOf(admin), seenAt: new Date(Date.now() - 120_000).toISOString()}],
            nextCursor: null,
            total: 1
          })
      }
    });

    await user.click(screen.getByRole('button', {name: 'Seen by 1'}));

    const dialog = await screen.findByRole('dialog', {name: 'Seen by 1'});
    const list = await within(dialog).findByRole('list', {name: 'People who have seen this post'});
    expect(within(list).getByRole('link', {name: 'Priya Raman'})).toBeDefined();
    expect(within(list).getByText('2 minutes ago').tagName).toBe('TIME');
    expect(api.calls('GET /api/v1/posts/:id/seen-by')[0]?.params.id).toBe(POST);
  });

  it('shows nothing before anyone has seen the post', () => {
    const {container} = renderComponent(<SeenBy postId={POST} count={0} canSeeList />);

    expect(container.textContent).toBe('');
  });
});
