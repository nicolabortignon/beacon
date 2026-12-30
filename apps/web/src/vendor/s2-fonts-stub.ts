/**
 * Replaces `@react-spectrum/s2/dist/private/Fonts` (see plugins/stub-s2-fonts.ts).
 *
 * The original loads Adobe Clean from Adobe's hosted font service. Beacon self-hosts Switzer and
 * Geist Mono instead, so this renders nothing and imports no stylesheet. It must keep the
 * original's export names. The service isn't named here because this file, comments included,
 * goes into dev's pre-bundled copy of S2, which should stay free of it. (Only the production
 * build is checked automatically.)
 */
export function Fonts(): null {
  return null;
}
