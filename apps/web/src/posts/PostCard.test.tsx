import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {formatDateTime} from '../lib/format';
import {sessionQueryKey} from '../lib/session';
import {EDITOR_LOADS} from '../test/editorLoads';
import {design, groupRefOf, owner, postFixture, summaryOf} from '../test/fixtures';
import {json, noContent, problem, reportRoutes} from '../test/mockApi';
import {renderComponent} from '../test/renderComponent';
import {PostCard} from './PostCard';

const article = () => screen.getByRole('article');

/** The items for managing the post, after the reader's own settings. */
const manageItems = (menu: HTMLElement) =>
  within(within(menu).getByRole('group', {name: 'Manage the post'}))
    .getAllByRole('menuitem')
    .map(item => item.textContent);

describe('PostCard', () => {
  it('says who wrote it, where and when, with the full time on focus', async () => {
    const post = postFixture(1, {
      author: summaryOf(owner),
      group: groupRefOf(design),
      createdAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString()
    });
    const {user} = renderComponent(<PostCard post={post} />);

    expect(within(article()).getByRole('link', {name: 'Maya Lindqvist'}).getAttribute('href')).toBe(
      `/people/${owner.id}`
    );
    expect(within(article()).getByRole('link', {name: 'Design'}).getAttribute('href')).toBe(
      `/groups/${design.id}`
    );
    const time = within(article()).getByRole('link', {name: '3 hours ago'});
    expect(time.getAttribute('href')).toBe(`/posts/${post.id}`);
    expect(time.querySelector('time')?.getAttribute('dateTime')).toBe(post.createdAt);

    await user.tab();
    await user.tab();
    await user.tab();
    expect(document.activeElement).toBe(time);
    expect((await screen.findByRole('tooltip')).textContent).toBe(formatDateTime(post.createdAt));
  });

  it('draws Spectrum’s focus ring on the post itself, the element a feed focuses', () => {
    // The ring was on an inner box that never takes focus, so the browser's black outline showed.
    const [focusRing] = style({outlineColor: 'focus-ring'})
      .split(/\s+/)
      .filter(name => name !== '' && !name.startsWith('-macro'));
    renderComponent(<PostCard post={postFixture(1)} posInSet={1} setSize={1} />);

    expect(article().tabIndex).toBe(0);
    expect(article().className.split(/\s+/)).toContain(focusRing);
  });

  it('holds its colour in S2’s container colour, as S2’s Card does, for the faces’ rings', () => {
    // S2's avatars in a group draw their rings in `--s2-container-bg`, the Provider's background
    // unless a container sets its own.
    const classes = (styles: string) =>
      styles.split(/\s+/).filter(name => name !== '' && !name.startsWith('-macro'));
    const containerColour = classes(
      style({
        '--s2-container-bg': {
          type: 'backgroundColor',
          value: {default: 'layer-2', forcedColors: 'Background'}
        },
        backgroundColor: '--s2-container-bg'
      })
    );
    renderComponent(<PostCard post={postFixture(1)} />);

    const card = article().lastElementChild as HTMLElement;
    expect(card.className.split(/\s+/)).toEqual(expect.arrayContaining(containerColour));
  });

  it('is labelled by its byline and described by its body', () => {
    renderComponent(<PostCard post={postFixture(1, {body: 'Launch day!'})} />);

    expect(article().getAttribute('aria-labelledby')).toBeTruthy();
    const label = document.getElementById(article().getAttribute('aria-labelledby')!);
    expect(label?.textContent).toBe('Theo Mensah in Design');
    const body = document.getElementById(article().getAttribute('aria-describedby')!);
    expect(body?.textContent).toBe('Launch day!');
  });

  it('leaves the group out inside the group itself', () => {
    renderComponent(<PostCard post={postFixture(1)} showGroup={false} />);

    expect(within(article()).queryByRole('link', {name: 'Design'})).toBeNull();
  });

  it('labels edited and pinned posts', () => {
    renderComponent(
      <PostCard post={postFixture(1, {editedAt: '2026-12-30T10:00:00Z', pinned: true})} />
    );

    expect(within(article()).getByText('Edited')).toBeDefined();
    expect(within(article()).getByText('Pinned')).toBeDefined();
  });

  it('has only the reader’s own settings in its menu when the server allows nothing else', async () => {
    const {user, queryClient} = renderComponent(
      <PostCard post={postFixture(1, {author: summaryOf(owner)})} />
    );
    await waitFor(() => expect(queryClient.getQueryData(sessionQueryKey)).toBeDefined());

    await user.click(screen.getByRole('button', {name: 'Actions for the post by Maya Lindqvist'}));

    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('group').map(group => group.getAttribute('aria-label'))).toEqual(
      ['Your settings for this post']
    );
  });

  it('offers only the actions the server allows', async () => {
    const {user} = renderComponent(
      <PostCard post={postFixture(1, {viewer: {canDelete: true}})} />
    );

    await user.click(screen.getByRole('button', {name: 'Actions for the post by Theo Mensah'}));

    expect(manageItems(await screen.findByRole('menu'))).toEqual(['Delete…']);
  });

  it('offers Edit, Pin and Delete when the server allows them all', async () => {
    const {user} = renderComponent(
      <PostCard post={postFixture(1, {viewer: {canEdit: true, canPin: true, canDelete: true}})} />
    );

    await user.click(screen.getByRole('button', {name: /Actions/}));

    expect(manageItems(await screen.findByRole('menu'))).toEqual(['Edit', 'Pin', 'Delete…']);
  });

  it('offers Report… on someone else’s post, after the rest, and reports it', async () => {
    const post = postFixture(1, {viewer: {canDelete: true}});
    const {user, api} = renderComponent(<PostCard post={post} />, {routes: reportRoutes()});

    await user.click(screen.getByRole('button', {name: 'Actions for the post by Theo Mensah'}));
    const report = await screen.findByRole('menuitem', {name: 'Report…'});
    const menu = screen.getByRole('menu');
    expect(within(menu).getAllByRole('group').map(group => group.getAttribute('aria-label'))).toEqual(
      ['Your settings for this post', 'Manage the post', 'Report the post']
    );
    expect(manageItems(menu)).toEqual(['Delete…']);
    await user.click(report);
    const dialog = await screen.findByRole('dialog', {name: 'Report this post?'});
    await user.click(within(dialog).getByRole('radio', {name: 'Spam'}));
    await user.click(within(dialog).getByRole('button', {name: 'Report'}));

    expect(await screen.findByText('Report sent')).toBeDefined();
    expect(api.calls('POST /api/v1/posts/:id/report').map(call => call.params.id)).toEqual([
      post.id
    ]);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', {name: /Actions/}))
    );
  });

  it('offers a fresh report dialog each time', async () => {
    const {user} = renderComponent(<PostCard post={postFixture(1)} />);
    const openReport = async () => {
      await user.click(screen.getByRole('button', {name: /Actions/}));
      await user.click(await screen.findByRole('menuitem', {name: 'Report…'}));
      return screen.findByRole('dialog', {name: 'Report this post?'});
    };

    const first = await openReport();
    await user.click(within(first).getByRole('radio', {name: 'Hate'}));
    await user.click(within(first).getByRole('button', {name: 'Cancel'}));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const second = await openReport();

    expect(
      (within(second).getByRole('radio', {name: 'Hate'}) as HTMLInputElement).checked
    ).toBe(false);
  });

  it('never offers Report on the reader’s own post', async () => {
    const {user, queryClient} = renderComponent(
      <PostCard post={postFixture(1, {author: summaryOf(owner), viewer: {canEdit: true}})} />
    );
    await waitFor(() => expect(queryClient.getQueryData(sessionQueryKey)).toBeDefined());

    await user.click(screen.getByRole('button', {name: /Actions/}));

    await screen.findByRole('menuitem', {name: 'Edit'});
    expect(screen.queryByRole('menuitem', {name: 'Report…'})).toBeNull();
  });

  it('edits in place, then returns to the actions menu', async () => {
    const post = postFixture(1, {body: 'Launch day!', viewer: {canEdit: true}});
    const {api, user} = renderComponent(<PostCard post={post} />, {
      routes: {
        'PATCH /api/v1/posts/:id': ({body}) =>
          json({...post, ...(body as {body: string}), editedAt: '2026-12-31T10:00:00Z'})
      }
    });

    await user.click(screen.getByRole('button', {name: /Actions/}));
    await user.click(await screen.findByRole('menuitem', {name: 'Edit'}));
    const editor = await within(article()).findByRole(
      'textbox',
      {name: 'Edit post'},
      EDITOR_LOADS
    );
    expect(screen.queryByRole('button', {name: /Actions/})).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(editor));
    await user.keyboard(' Doors open at 9.');
    await user.click(screen.getByRole('button', {name: 'Save'}));

    await waitFor(() => expect(screen.queryByRole('textbox', {name: 'Edit post'})).toBeNull());
    expect(api.calls('PATCH /api/v1/posts/:id')[0]?.body).toEqual({
      body: 'Launch day! Doors open at 9.'
    });
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', {name: /Actions/}))
    );
  });

  it('pins a post, and offers to unpin it afterwards', async () => {
    const post = postFixture(1, {viewer: {canPin: true}});
    const {user, api} = renderComponent(<PostCard post={post} />, {
      routes: {'POST /api/v1/posts/:id/pin': () => json({...post, pinned: true})}
    });

    await user.click(screen.getByRole('button', {name: /Actions/}));
    await user.click(await screen.findByRole('menuitem', {name: 'Pin'}));

    expect(await screen.findByText('Post pinned.')).toBeDefined();
    expect(api.calls('POST /api/v1/posts/:id/pin')[0]?.params.id).toBe(post.id);
  });

  it('explains the pin limit', async () => {
    const {user} = renderComponent(<PostCard post={postFixture(1, {viewer: {canPin: true}})} />, {
      routes: {'POST /api/v1/posts/:id/pin': () => problem(409, 'pin_limit')}
    });

    await user.click(screen.getByRole('button', {name: /Actions/}));
    await user.click(await screen.findByRole('menuitem', {name: 'Pin'}));

    expect(
      await screen.findByText(
        'The post wasn’t pinned. A group can have 3 pinned posts at most. Unpin one first.'
      )
    ).toBeDefined();
    // Asking again would get the same answer.
    expect(screen.queryByRole('button', {name: 'Try again'})).toBeNull();
  });

  it('offers to pin again from the toast when Beacon couldn’t be reached', async () => {
    const post = postFixture(1, {viewer: {canPin: true}});
    let reachable = false;
    const {user, api} = renderComponent(<PostCard post={post} />, {
      routes: {
        'POST /api/v1/posts/:id/pin': () => {
          if (!reachable) throw new TypeError('Failed to fetch');
          return json({...post, pinned: true});
        }
      }
    });

    await user.click(screen.getByRole('button', {name: /Actions/}));
    await user.click(await screen.findByRole('menuitem', {name: 'Pin'}));
    expect(
      await screen.findByText(
        'The post wasn’t pinned. Beacon couldn’t be reached. Check your connection and try again.'
      )
    ).toBeDefined();
    reachable = true;
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    expect(await screen.findByText('Post pinned.')).toBeDefined();
    expect(api.calls('POST /api/v1/posts/:id/pin').map(call => call.params.id)).toEqual([
      post.id,
      post.id
    ]);
  });

  it('unpins a pinned post', async () => {
    const post = postFixture(1, {pinned: true, viewer: {canPin: true}});
    const {user, api} = renderComponent(<PostCard post={post} />, {
      routes: {'DELETE /api/v1/posts/:id/pin': () => json({...post, pinned: false})}
    });

    await user.click(screen.getByRole('button', {name: /Actions/}));
    await user.click(await screen.findByRole('menuitem', {name: 'Unpin'}));

    expect(await screen.findByText('Post unpinned.')).toBeDefined();
    expect(api.calls('DELETE /api/v1/posts/:id/pin')).toHaveLength(1);
  });

  it('deletes only after the reader confirms', async () => {
    const post = postFixture(1, {viewer: {canDelete: true}});
    const onDeleted = vi.fn();
    const {user, api} = renderComponent(<PostCard post={post} onDeleted={onDeleted} />, {
      routes: {'DELETE /api/v1/posts/:id': () => noContent()}
    });

    await user.click(screen.getByRole('button', {name: /Actions/}));
    await user.click(await screen.findByRole('menuitem', {name: 'Delete…'}));
    const dialog = await screen.findByRole('alertdialog', {name: 'Delete this post?'});
    expect(dialog.textContent).toContain('It will be removed from Design for everyone.');
    expect(api.calls('DELETE /api/v1/posts/:id')).toHaveLength(0);

    await user.click(within(dialog).getByRole('button', {name: 'Delete'}));

    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(post.id));
    expect(api.calls('DELETE /api/v1/posts/:id')[0]?.params.id).toBe(post.id);
    expect(await screen.findByText('Post deleted.')).toBeDefined();
  });

  it('keeps the post when the reader cancels', async () => {
    const {user, api} = renderComponent(
      <PostCard post={postFixture(1, {viewer: {canDelete: true}})} />
    );

    await user.click(screen.getByRole('button', {name: /Actions/}));
    await user.click(await screen.findByRole('menuitem', {name: 'Delete…'}));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Cancel'})
    );

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(api.calls('DELETE /api/v1/posts/:id')).toHaveLength(0);
  });

  it('says why a deletion failed', async () => {
    const {user} = renderComponent(
      <PostCard post={postFixture(1, {viewer: {canDelete: true}})} />,
      {routes: {'DELETE /api/v1/posts/:id': () => problem(403, 'forbidden')}}
    );

    await user.click(screen.getByRole('button', {name: /Actions/}));
    await user.click(await screen.findByRole('menuitem', {name: 'Delete…'}));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Delete'})
    );

    expect(
      await screen.findByText('The post wasn’t deleted. You don’t have permission to do that.')
    ).toBeDefined();
  });
});
