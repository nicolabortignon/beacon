import type {HashtagPostsPage} from '@beacon/core';
import {screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {announcementFixture} from '../test/announcementFixtures';
import {conversationsPageFixture, directFixture} from '../test/chatFixtures';
import {design, groupSummaryOf, postsFixture} from '../test/fixtures';
import {json, type MockRoutes} from '../test/mockApi';
import {renderApp} from '../test/renderApp';
import {setScreenWidth} from '../test/screenWidth';

// What a hashtag's feed shows is tested with the post page (post.test.tsx); here, its layout.

const routes: MockRoutes = {
  'GET /api/v1/hashtags/:tag/posts': () =>
    json({tag: 'launch', items: postsFixture(2, 2), nextCursor: null} satisfies HashtagPostsPage),
  'GET /api/v1/groups': () => json({items: [groupSummaryOf(design)], nextCursor: null}),
  'GET /api/v1/announcements': () =>
    json({items: [announcementFixture(1)], nextCursor: null, viewerCanPublish: false}),
  'GET /api/v1/conversations': () => json(conversationsPageFixture([directFixture()]))
};

describe('a hashtag’s feed', () => {
  it.each([1024, 1920])(
    'keeps the page to one reading column at %ipx, with nothing beside the posts',
    async width => {
      setScreenWidth(width);
      const {api} = renderApp('/hashtags/launch', {routes});

      const feed = await screen.findByRole('feed', {name: 'Posts with #launch'});
      const page = document.querySelector<HTMLElement>('[data-page-width]')!;
      expect(page.dataset.pageWidth).toBe('reading');
      // The heading and the posts share the one column.
      const heading = await screen.findByRole('heading', {level: 1, name: '#launch'});
      const column = [...page.children].find(child => child.contains(heading));
      expect(column?.contains(feed)).toBe(true);
      expect(screen.queryByRole('region', {name: 'Announcements, groups and chats'})).toBeNull();
      expect(api.calls('GET /api/v1/announcements')).toHaveLength(0);
      expect(api.calls('GET /api/v1/conversations')).toHaveLength(0);
      expect(api.calls('GET /api/v1/groups')).toHaveLength(0);
    }
  );
});
