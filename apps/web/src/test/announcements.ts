/** What the shared announcer (ui/announce.ts) last said to screen readers. */
export function lastAnnouncement(): string | null | undefined {
  return document.querySelector('[data-announcer="beacon"]')?.textContent;
}
