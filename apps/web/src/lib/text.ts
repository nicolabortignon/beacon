// Text rules shared with the server (crates/server/src/posts.rs), which decides what counts as
// something written.

/**
 * Unicode's Default_Ignorable_Code_Point set (16.0), as the server lists it: characters that show
 * nothing by themselves, such as the soft hyphen, zero-width spaces and joiners, bidirectional
 * controls, Hangul fillers, variation selectors and tag characters.
 */
const DEFAULT_IGNORABLE: readonly (readonly [number, number])[] = [
  [0x00ad, 0x00ad],
  [0x034f, 0x034f],
  [0x061c, 0x061c],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x206f],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff0, 0xfff8],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0xe0000, 0xe0fff]
];

const WHITE_SPACE = /^\p{White_Space}$/u;
const MARK = /^\p{M}$/u;
const BLANK_BRAILLE = 0x2800;

/**
 * Whether `character` (one code point) is drawn as a character of its own: not whitespace, a
 * default ignorable code point or the blank Braille pattern, which show nothing, nor a combining
 * mark, which only changes the character before it.
 */
function isVisibleBase(character: string): boolean {
  const code = character.codePointAt(0) ?? 0;
  return !(
    WHITE_SPACE.test(character) ||
    code === BLANK_BRAILLE ||
    DEFAULT_IGNORABLE.some(([first, last]) => code >= first && code <= last) ||
    MARK.test(character)
  );
}

/**
 * Whether `text` has anything that shows. The server refuses a post, comment or poll option
 * without (a body of zero-width spaces, say), so the composers say so before sending.
 */
export function hasVisibleCharacter(text: string): boolean {
  for (const character of text) {
    if (isVisibleBase(character)) return true;
  }
  return false;
}
