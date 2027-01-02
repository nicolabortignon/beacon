import {act, screen, within} from '@testing-library/react';
import {createElement} from 'react';
import {describe, expect, it, vi} from 'vitest';
import {directFixture, messageFixture, messagesPageFixture} from '../test/chatFixtures';
import {localFile, stubObjectUrls, uploadOf} from '../test/mediaFixtures';
import {json} from '../test/mockApi';
import {mockXhr} from '../test/mockXhr';
import {renderApp} from '../test/renderApp';

// Counts how often a message's body is drawn: the real BeaconMarkdown, counted.
const drawn = vi.hoisted(() => ({bodies: 0}));
vi.mock('../posts/BeaconMarkdown', async importOriginal => {
  const actual = await importOriginal<typeof import('../posts/BeaconMarkdown')>();
  return {
    ...actual,
    BeaconMarkdown: (props: Parameters<typeof actual.BeaconMarkdown>[0]) => {
      drawn.bodies++;
      return createElement(actual.BeaconMarkdown, props);
    }
  };
});

describe('a conversation, as files upload', () => {
  it('leaves its messages alone while a file uploads', async () => {
    const xhr = mockXhr();
    stubObjectUrls();
    const conversation = directFixture();
    const messages = [1, 2, 3].map(n => messageFixture(n));
    const {user} = renderApp(`/chat/${conversation.id}`, {
      routes: {
        'GET /api/v1/conversations/:id': () => json(conversation),
        'GET /api/v1/conversations/:id/messages': () => json(messagesPageFixture(messages)),
        'POST /api/v1/conversations/:id/read': () => json({notifications: 0, chat: 0}),
        'GET /api/v1/me/unread-counts': () => json({notifications: 0, chat: 0})
      }
    });
    const region = await screen.findByRole('region', {name: 'Messages in Theo Mensah'});
    await within(region).findByText('Message number 3');
    const before = drawn.bodies;

    const photo = localFile('beach.jpg', 'image/jpeg', 4000);
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, [photo]);
    for (const loaded of [1000, 2000, 3000]) act(() => xhr.latest().progress(loaded, 4000));
    act(() => xhr.latest().respond(201, uploadOf(photo, 1)));
    await screen.findByRole('button', {name: 'Add description to beach.jpg'});

    expect(drawn.bodies).toBe(before);
  });
});
