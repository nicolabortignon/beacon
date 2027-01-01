import {parseChangelog} from '@beacon/core';
import changelog from '../../../../CHANGELOG.md?raw';

/**
 * Every release in the repository's CHANGELOG.md, newest first. The text is built into the What's
 * new page's own chunk and parsed once, when that page first loads; nothing is fetched.
 */
export const releases = parseChangelog(changelog);
