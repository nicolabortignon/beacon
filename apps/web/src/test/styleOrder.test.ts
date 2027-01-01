import {readdirSync, readFileSync} from 'node:fs';
import {join, relative} from 'node:path';
import ts from 'typescript';
import {describe, expect, it} from 'vitest';

// In the S2 style macro, `font: '…'` sets the colour too (each type style has its own), and a later
// key wins. So a `color` written before `font` in the same style object is silently thrown away:
// the visual QA of 2027-01-01 found a skip link whose text matched its background (1:1) and a "+2"
// on a black scrim in near-black, both for this reason. Write `color` after `font`.

const SRC = join(__dirname, '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, {withFileTypes: true}).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

function keyOf(property: ts.PropertyAssignment): string | null {
  const {name} = property;
  return ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : null;
}

/** `file:line` of each `style({…})` whose `color` comes before its `font`. */
function colorBeforeFont(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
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
        found.push(`${relative(SRC, file)}:${line + 1}`);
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
    const offenders = sourceFiles(SRC)
      .flatMap(colorBeforeFont)
      .filter(offender => !FIXES_PENDING.some(file => offender.startsWith(`${file}:`)));
    expect(offenders).toEqual([]);
  });
});
