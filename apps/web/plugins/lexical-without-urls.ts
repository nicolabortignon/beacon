import path from 'node:path';

const LEXICAL_MODULE =
  /[\\/]node_modules[\\/](?:lexical|@lexical[\\/][^\\/]+)[\\/]dist[\\/][^\\/]+\.m?js$/;

/** The page Lexical's minified errors and warnings link to, with the code and arguments. */
const ERROR_PAGE = /(["'`])https:\/\/lexical\.dev\/docs\/error\1/g;

/**
 * The same reference without a host. Lexical still appends the code and arguments, so a message
 * reads "Minified Lexical error #12; visit lexical:docs/error?code=12 …".
 */
const ERROR_REFERENCE = '"lexical:docs/error"';

/** How @lexical/link gives a URL without a scheme an https one: `https://${url}`. */
const SCHEMELESS_TO_HTTPS = /`https:\/\/\$\{([A-Za-z_$][\w$]*)\}`/g;

/** What scripts/check-no-external.mjs counts as an absolute URL. */
const ABSOLUTE_URL = /https?:\/\/[^\s"'`()<>\\]+/;

export interface LexicalWithoutUrlsPlugin {
  name: string;
  apply: 'build';
  enforce: 'pre';
  transform(
    this: {error(message: string): never},
    code: string,
    id: string
  ): {code: string; map: null} | null;
}

/**
 * Lexical's production files hold two kinds of absolute URL, which the build's no-external check
 * (scripts/check-no-external.mjs) rightly rejects. Rather than allow them, the build removes them
 * from Lexical's files:
 * - minified errors and warnings link to Lexical's error page. The link becomes
 *   "lexical:docs/error", which keeps the error code and arguments but names no host;
 * - @lexical/link turns a URL without a scheme into "https://<url>". Beacon only stores links
 *   with an explicit http, https or mailto scheme, so a URL without one is left as it is
 *   (relative) instead of pointing at whatever host its text names.
 *
 * If a Lexical update brought a URL this doesn't know how to remove, the build fails here.
 */
export function lexicalWithoutUrls(): LexicalWithoutUrlsPlugin {
  return {
    name: 'beacon:lexical-without-urls',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      const file = id.split('?')[0] ?? id;
      if (!LEXICAL_MODULE.test(file)) return null;
      const rewritten = code
        .replace(ERROR_PAGE, ERROR_REFERENCE)
        .replace(SCHEMELESS_TO_HTTPS, '$1');
      const left = ABSOLUTE_URL.exec(rewritten)?.[0];
      if (left) {
        this.error(
          `${path.basename(file)} contains ${left}, which plugins/lexical-without-urls.ts ` +
            "doesn't know how to remove. Teach it to, without adding the URL to the no-external " +
            "check's allowlist."
        );
      }
      return rewritten === code ? null : {code: rewritten, map: null};
    }
  };
}
