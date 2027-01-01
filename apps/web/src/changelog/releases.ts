import {parseChangelog} from '@beacon/core';
import changelog from '../../../../CHANGELOG.md?raw';

/**
 * Every release in the repository's CHANGELOG.md, newest first. The text is built into the What's
 * new page's own chunk and parsed once, when that page first loads; nothing is fetched.
 *
 * Import this only from that lazily loaded page (routes/changelog.tsx): anywhere in the app frame,
 * it would bring the whole changelog and its parser into every first load. VersionLink needs only
 * the version.
 */
export const releases = parseChangelog(changelog);
