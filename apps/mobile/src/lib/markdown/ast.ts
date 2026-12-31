// TEMPORARY local copy of the Beacon Markdown contract types, from the "AST" section of
// docs/plans/2026-12-31-v0.0.3-groups-posts.md (copied verbatim, plus `export`).
// Delete this file when `feature/content` lands, and import `Block` and `Inline` from
// `@beacon/core` instead.

export type Block =
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'heading'; level: 1 | 2 | 3; children: Inline[] }
  | { type: 'quote'; children: Block[] }
  | { type: 'list'; ordered: boolean; start: number | null; items: Block[][] }
  | { type: 'code'; lang: string | null; text: string }
  | { type: 'divider' };
export type Inline =
  | { type: 'text'; text: string }
  | { type: 'strong' | 'em' | 'del'; children: Inline[] }
  | { type: 'code'; text: string }
  | { type: 'link'; href: string; children: Inline[] }
  | { type: 'mention'; userId: string; name: string }
  | { type: 'hashtag'; tag: string; text: string } // tag: normalised; text: as written, without '#'
  | { type: 'break' };
