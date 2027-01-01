import ts from 'typescript';
import {describe, expect, it} from 'vitest';

// In the S2 style macro, `font: '…'` sets the colour too (each type style has its own), and a later
// key wins. So a `color` written before `font` in the same style object is silently thrown away:
// the visual QA of 2027-01-01 found a skip link whose text matched its background (1:1) and a "+2"
// on a black scrim in near-black, both for this reason. Write `color` after `font`.

// Every source file under src/, as text, keyed by its path from src/ ("posts/PostCard.tsx").
const SOURCES = Object.fromEntries(
  Object.entries(
    import.meta.glob<string>(['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}'], {
      query: '?raw',
      import: 'default',
      eager: true
    })
  ).map(([path, text]) => [path.replace(/^\.\.\//, ''), text])
);

function keyOf(property: ts.PropertyAssignment): string | null {
  const {name} = property;
  return ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : null;
}

/** `file:line` of each `style({…})` whose `color` comes before its `font`. */
function colorBeforeFont(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    const [argument] = ts.isCallExpression(node) ? node.arguments : [];
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'style' &&
      argument &&
      ts.isObjectLiteralExpression(argument)
    ) {
      const properties = argument.properties.filter(ts.isPropertyAssignment);
      const keys = properties.map(keyOf);
      const color = keys.indexOf('color');
      const font = keys.indexOf('font');
      if (color !== -1 && font !== -1 && color < font) {
        const {line} = source.getLineAndCharacterOfPosition(properties[color]!.getStart());
        found.push(`${file}:${line + 1}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

// Aston's files, which Aston is fixing (claims board, 2027-01-01): take a file off this list in the
// commit that fixes it.
const FIXES_PENDING = ['app/AppShell.tsx', 'app/Initials.tsx'];

describe('style macro key order', () => {
  it('never writes a colour that a later `font` would throw away', () => {
    const offenders = Object.entries(SOURCES)
      .flatMap(([file, text]) => colorBeforeFont(file, text))
      .filter(offender => !FIXES_PENDING.some(file => offender.startsWith(`${file}:`)));
    expect(offenders).toEqual([]);
  });
});
