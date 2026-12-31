// Resolves Spectrum design tokens (the `@adobe/spectrum-tokens/src/*.json` format).
//
// A token has either a `value` or `sets`, keyed by colour scheme (`light`, `dark`, `wireframe`)
// or platform scale (`desktop`, `mobile`). Sets may nest. A string value of the form `{name}`
// is a reference to another token; references can appear inside composite values too.
//
// This module is pure (no Node APIs) and uses erasable TypeScript only, so the build script can
// import it with Node's built-in type stripping.

export type ColorScheme = 'light' | 'dark';
export type Scale = 'desktop' | 'mobile';

export interface ResolveContext {
  colorScheme: ColorScheme;
  scale: Scale;
}

export type TokenValue = string | number | boolean | null | TokenValue[] | { [key: string]: TokenValue };

export interface RawToken {
  value?: TokenValue;
  sets?: Record<string, RawToken>;
  [key: string]: unknown;
}

export type TokenDictionary = Record<string, RawToken>;

export class TokenResolutionError extends Error {
  readonly tokenName: string;

  constructor(tokenName: string, message: string) {
    super(message);
    this.name = 'TokenResolutionError';
    this.tokenName = tokenName;
  }
}

const REFERENCE = /^\{([^{}]+)\}$/;

/** Merges several token files into one dictionary. Token names must be unique across files. */
export function mergeTokenFiles(files: readonly TokenDictionary[]): TokenDictionary {
  const merged: TokenDictionary = {};
  for (const file of files) {
    for (const [name, token] of Object.entries(file)) {
      if (Object.hasOwn(merged, name)) {
        throw new TokenResolutionError(name, `Duplicate token name "${name}"`);
      }
      merged[name] = token;
    }
  }
  return merged;
}

/** Resolves one token for a colour scheme and scale, following sets and references. */
export function resolveToken(tokens: TokenDictionary, name: string, context: ResolveContext): TokenValue {
  return resolveNamed(tokens, name, context, []);
}

/** Resolves every token (or the named ones) for a context, so no `{alias}` references remain. */
export function resolveAliases(
  tokens: TokenDictionary,
  context: ResolveContext,
  names: readonly string[] = Object.keys(tokens),
): Record<string, TokenValue> {
  const resolved: Record<string, TokenValue> = {};
  for (const name of names) {
    resolved[name] = resolveToken(tokens, name, context);
  }
  return resolved;
}

const ALL_CONTEXTS: readonly ResolveContext[] = [
  { colorScheme: 'light', scale: 'desktop' },
  { colorScheme: 'light', scale: 'mobile' },
  { colorScheme: 'dark', scale: 'desktop' },
  { colorScheme: 'dark', scale: 'mobile' },
];

/**
 * Resolves a token that should be the same for every colour scheme and scale (spacing, radii,
 * weights) and throws if it isn't, so a scale-specific value is never silently flattened.
 */
export function resolveInvariant(tokens: TokenDictionary, name: string): TokenValue {
  const [first, ...rest] = ALL_CONTEXTS.map((context) => ({ context, value: resolveToken(tokens, name, context) }));
  const expected = JSON.stringify(first?.value);
  const different = rest.find(({ value }) => JSON.stringify(value) !== expected);
  if (first === undefined || different !== undefined) {
    const where = different === undefined ? '' : ` (${different.context.colorScheme}/${different.context.scale})`;
    throw new TokenResolutionError(
      name,
      `Token "${name}" differs between desktop/mobile or light/dark${where}; resolve it per scale or scheme instead`,
    );
  }
  return first.value;
}

function resolveNamed(tokens: TokenDictionary, name: string, context: ResolveContext, chain: readonly string[]): TokenValue {
  const path = [...chain, name];
  if (chain.includes(name)) {
    throw new TokenResolutionError(name, `Circular token reference: ${path.join(' -> ')}`);
  }
  const token = Object.hasOwn(tokens, name) ? tokens[name] : undefined;
  if (token === undefined) {
    const detail = chain.length > 0 ? ` (via ${path.join(' -> ')})` : '';
    throw new TokenResolutionError(name, `Unknown token "${name}"${detail}`);
  }
  return resolveValue(tokens, selectSet(token, name, context), context, path);
}

function selectSet(token: RawToken, name: string, context: ResolveContext): TokenValue {
  let node = token;
  while (node.sets !== undefined) {
    const next = node.sets[context.colorScheme] ?? node.sets[context.scale];
    if (next === undefined) {
      const available = Object.keys(node.sets).join(', ');
      throw new TokenResolutionError(
        name,
        `Token "${name}" has no set for ${context.colorScheme}/${context.scale} (has: ${available})`,
      );
    }
    node = next;
  }
  if (node.value === undefined) {
    throw new TokenResolutionError(name, `Token "${name}" has no value`);
  }
  return node.value;
}

function resolveValue(tokens: TokenDictionary, value: TokenValue, context: ResolveContext, chain: readonly string[]): TokenValue {
  if (typeof value === 'string') {
    const reference = REFERENCE.exec(value);
    return reference?.[1] === undefined ? value : resolveNamed(tokens, reference[1], context, chain);
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveValue(tokens, item, context, chain));
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, resolveValue(tokens, item, context, chain)]),
    );
  }
  return value;
}

/** Reads a dimension such as `"8px"` as a number of pixels. */
export function parseDimension(value: TokenValue): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const match = /^(-?\d+(?:\.\d+)?)px$/.exec(value.trim());
    if (match?.[1] !== undefined) return Number(match[1]);
  }
  throw new Error(`Expected a pixel dimension, got ${JSON.stringify(value)}`);
}

const FONT_WEIGHTS: Record<string, number> = {
  thin: 100,
  'extra-light': 200,
  light: 300,
  regular: 400,
  medium: 500,
  'semi-bold': 600,
  bold: 700,
  'extra-bold': 800,
  black: 900,
};

/** Maps a Spectrum font weight name (`"extra-bold"`) or number to a numeric CSS weight. */
export function parseFontWeight(value: TokenValue): number {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 1000) return value;
  if (typeof value === 'string' && Object.hasOwn(FONT_WEIGHTS, value)) {
    const weight = FONT_WEIGHTS[value];
    if (weight !== undefined) return weight;
  }
  throw new Error(`Unknown font weight ${JSON.stringify(value)}`);
}
