import type {HashtagPostsPage} from '@beacon/core';
import {screen, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {announcementFixture} from '../test/announcementFixtures';
import {conversationsPageFixture, directFixture} from '../test/chatFixtures';
import {design, groupSummaryOf, postsFixture} from '../test/fixtures';
import {json, type MockRoutes} from '../test/mockApi';
import {renderApp} from '../test/renderApp';
import {setScreenWidth} from '../test/screenWidth';

// What a hashtag's feed shows is tested with the post page (post.test.tsx); here, its layout.

const SIDE = 'Announcements, groups and chats';

const routes: MockRoutes = {
  'GET /api/v1/hashtags/:tag/posts': () =>
    json({tag: 'launch', items: postsFixture(2, 2), nextCursor: null} satisfies HashtagPostsPage),
  'GET /api/v1/groups': () => json({items: [groupSummaryOf(design)], nextCursor: null}),
  'GET /api/v1/announcements': () =>
    json({items: [announcementFixture(1)], nextCursor: null, viewerCanPublish: false}),
  'GET /api/v1/conversations': () => json(conversationsPageFixture([directFixture()]))
};

describe('a hashtag’s feed, beside it', () => {
  it('shows the feeds’ side column from 1280px, after the posts', async () => {
    setScreenWidth(1280);
    renderApp('/hashtags/launch', {routes});

    const feed = await screen.findByRole('feed', {name: 'Posts with #launch'});
    const side = await screen.findByRole('region', {name: SIDE});
    expect(feed.compareDocumentPosition(side) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(await within(side).findByRole('row', {name: /^Announcement number 1 /})).toBeDefined();
    expect(await within(side).findByRole('row', {name: /^Design /})).toBeDefined();
    expect(await within(side).findByRole('row', {name: /^Theo Mensah, /})).toBeDefined();
    expect(document.querySelector<HTMLElement>('[data-page-width]')?.dataset.pageWidth).toBe(
      'columns'
    );
  });

  it('leaves it out below 1280px, asking for none of it', async () => {
    const {api} = renderApp('/hashtags/launch', {routes});

    await screen.findByRole('feed', {name: 'Posts with #launch'});
    expect(screen.queryByRole('region', {name: SIDE})).toBeNull();
    expect(api.calls('GET /api/v1/announcements')).toHaveLength(0);
    expect(api.calls('GET /api/v1/conversations')).toHaveLength(0);
    expect(api.calls('GET /api/v1/groups')).toHaveLength(0);
  });
});
