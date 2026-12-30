#!/usr/bin/env node
// Regenerates src/generated/spectrum.ts from the installed @adobe/spectrum-tokens package.
// Usage: npm run build -w @beacon/tokens
// generate.ts is TypeScript; Node 26 runs it directly with built-in type stripping.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import { GENERATED_FILE, buildSpectrumModel, loadSpectrumTokens, renderSpectrumModule } from './generate.ts';

const source = loadSpectrumTokens();
const model = buildSpectrumModel(source);
mkdirSync(dirname(GENERATED_FILE), { recursive: true });
writeFileSync(GENERATED_FILE, renderSpectrumModule(model));

const roles = Object.keys(model.colors.light).length - 1;
console.log(
  `Wrote ${relative(process.cwd(), GENERATED_FILE)} from @adobe/spectrum-tokens ${source.version}: ` +
    `${roles} colour roles + gray scale per scheme, ${Object.keys(model.spacing).length} spacing steps, ` +
    `${Object.keys(model.fontSize.mobile).length} font sizes per scale.`,
);
