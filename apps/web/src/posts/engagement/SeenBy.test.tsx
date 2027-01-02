import {screen, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {admin, member, owner, summaryOf} from '../../test/fixtures';
import {json, personPhoto, withPhoto} from '../../test/mockApi';
import {renderComponent} from '../../test/renderComponent';
import {SeenBy} from './SeenBy';

const POST = '0190a5d3-0000-7000-c000-000000000001';

describe('SeenBy', () => {
  it('is plain text for readers who can’t see who', () => {
    renderComponent(<SeenBy postId={POST} count={3} canSeeList={false} people={[]} />);

    expect(screen.getByText('Seen by 3').tagName).toBe('SPAN');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('opens the list of who has seen the post, for those allowed', async () => {
    const {api, user} = renderComponent(<SeenBy postId={POST} count={1} canSeeList people={[]} />, {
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

  it('shows the last people to see it before the text, for those who may open the list', () => {
    const people = [summaryOf(admin), withPhoto(summaryOf(owner), 2), summaryOf(member)];
    renderComponent(<SeenBy postId={POST} count={57} canSeeList people={people} />);

    // Its name stays its text: the faces repeat the top of the list it opens.
    const button = screen.getByRole('button', {name: 'Seen by 57'});
    const faces = button.firstElementChild;
    expect(faces?.getAttribute('aria-hidden')).toBe('true');
    const group = faces?.querySelector('[role="group"]');
    expect(
      Array.from(group?.children ?? []).map(
        person => person.querySelector('img')?.getAttribute('src') ?? person.textContent
      )
    ).toEqual(['P', personPhoto(2).thumb, 'T']);
    expect(button.lastChild?.textContent).toBe('Seen by 57');
    expect(within(button).queryByText(/^\+\d+$/)).toBeNull();
  });

  it('never shows faces as plain text, to readers who can’t see who', () => {
    const {container} = renderComponent(
      <SeenBy postId={POST} count={57} canSeeList={false} people={[summaryOf(admin)]} />
    );

    expect(container.querySelector('[role="group"]')).toBeNull();
    expect(container.textContent).toBe('Seen by 57');
  });

  it('is its text alone without people to show', () => {
    renderComponent(<SeenBy postId={POST} count={57} canSeeList people={[]} />);

    const button = screen.getByRole('button', {name: 'Seen by 57'});
    expect(button.querySelector('[role="group"]')).toBeNull();
    expect(button.textContent).toBe('Seen by 57');
  });

  it('shows nothing before anyone has seen the post', () => {
    const {container} = renderComponent(
      <SeenBy postId={POST} count={0} canSeeList people={[summaryOf(admin)]} />
    );

    expect(container.textContent).toBe('');
  });
});
