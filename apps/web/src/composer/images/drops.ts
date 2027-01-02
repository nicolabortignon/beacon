// Drops whose files the text took (images placed at the drop point). The composer's frame, which
// takes files dropped anywhere on it (useFileDrop), leaves these alone, so they aren't added twice.
// Nothing here imports Lexical.

const takenByText = new WeakSet<Event>();

export function takeDrop(event: Event): void {
  takenByText.add(event);
}

export function isDropTakenByText(event: Event): boolean {
  return takenByText.has(event);
}
