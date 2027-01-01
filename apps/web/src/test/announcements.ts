/** What the engagement announcer (posts/engagement/announcer.ts) last said to screen readers. */
export function lastAnnouncement(): string | null | undefined {
  return document.querySelector('[data-announcer="engagement"]')?.textContent;
}
