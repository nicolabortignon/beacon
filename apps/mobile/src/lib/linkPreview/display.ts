// How a link preview on a post opens and names its site. Pure, so it's tested in Node.

import { safeLinkHref } from '../markdown/renderModel';

/** The address the card opens in the system browser, or null unless it's plain http(s). */
export function webHref(url: string): string | null {
  const href = safeLinkHref(url);
  return href !== null && /^https?:/.test(href) ? href : null;
}

/** "example.org", for naming the card when the site gave no name or title. */
export function siteHost(url: string): string {
  return /^https?:\/\/([^/?#:]+)/i.exec(url)?.[1] ?? url;
}
