// What each privacy setting promises, in the words people read when they choose it (group
// creation, settings, the console) and on the group's About tab, and the composer's "who can see
// this" line. Closed and secret groups are read by their members and the organisation's owners
// and admins (Peacock), so no sentence says "only members".

import {describe, expect, it} from 'vitest';
import {audienceOf, PRIVACY_DESCRIPTIONS} from './privacy';

describe('PRIVACY_DESCRIPTIONS', () => {
  it('says who can find each group and read its posts', () => {
    expect(PRIVACY_DESCRIPTIONS).toEqual({
      open: 'Anyone in the organisation can find the group, read its posts and join.',
      closed:
        'Anyone can find the group and see who’s in it. Only members and the organisation’s owners and admins read its posts.',
      secret:
        'Only members and the organisation’s owners and admins can find the group, see who’s in it and read its posts.'
    });
  });
});

describe('audienceOf', () => {
  it('names the organisation for an open group', () => {
    expect(audienceOf({name: 'Everyone', privacy: 'open'}, 'Northwind')).toBe(
      'Everyone at Northwind can see this post.'
    );
    expect(audienceOf({name: 'Everyone', privacy: 'open'}, null)).toBe(
      'Everyone in your organisation can see this post.'
    );
  });

  it('counts the organisation’s owners and admins in a closed group’s audience', () => {
    expect(audienceOf({name: 'Board', privacy: 'closed'}, 'Northwind')).toBe(
      'Only members of Board and your organisation’s owners and admins can see this post.'
    );
  });

  it('says a secret group is secret, and who still sees its posts', () => {
    expect(audienceOf({name: 'Board', privacy: 'secret'}, 'Northwind')).toBe(
      'Board is secret: only its members and your organisation’s owners and admins can see this post.'
    );
  });
});
