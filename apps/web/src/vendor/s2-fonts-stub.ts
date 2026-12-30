/**
 * Replaces `@react-spectrum/s2/dist/private/Fonts` (see `stubS2Fonts` in vite.config.ts).
 *
 * The original loads Adobe Clean from Adobe's hosted font service. Beacon self-hosts Switzer and
 * Geist Mono instead (src/styles/fonts.css), so this renders nothing and imports no stylesheet.
 * It must keep the original's export names. Keep the font service's name out of this file: it
 * ends up in the dev bundle, which is checked for it.
 */
export function Fonts(): null {
  return null;
}
