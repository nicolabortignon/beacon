#!/usr/bin/env node
// Screenshots of a page at several widths, taken by the dev browser container
// (deploy/compose.dev.yaml, service `browser`), so agents can look at rendered pages.
//
//   node scripts/dev/screenshot.mjs <url> [--widths 390,768,1280] [--out dir] [--dark]
//                                   [--cookie name=value] [--wait-for <css selector>]
//
// Writes one full-page PNG per width and prints their paths. localhost and 127.0.0.1 in the URL
// become host.docker.internal, since the browser runs in Docker; the dev server has to listen
// beyond localhost for that (e.g. `npm run dev:web -- --host`). --cookie sets a cookie for the
// URL's host, e.g. a session cookie from signing in through the API.
import {mkdirSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {chromium} from 'playwright-core';

const args = process.argv.slice(2);
const option = name => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
};
const url = args.find(arg => /^https?:\/\//.test(arg));
if (!url) {
  console.error('usage: screenshot.mjs <url> [--widths 390,768,1280] [--out dir] [--dark] [--cookie name=value] [--wait-for selector]');
  process.exit(64);
}
const widths = (option('widths') ?? '390,768,1280').split(',').map(Number).filter(Boolean);
const outDir = resolve(option('out') ?? join(process.env.TMPDIR ?? '/tmp', 'beacon-screenshots'));
const endpoint = process.env.BEACON_BROWSER_WS ?? 'ws://127.0.0.1:3300/';
const target = new URL(url);
if (['localhost', '127.0.0.1'].includes(target.hostname)) target.hostname = 'host.docker.internal';

mkdirSync(outDir, {recursive: true});
let browser;
try {
  browser = await chromium.connect(endpoint, {timeout: 15_000});
} catch (error) {
  console.error(`Can't reach the dev browser at ${endpoint}. Is it running? (docker compose -f deploy/compose.dev.yaml up -d)\n${error.message}`);
  process.exit(69);
}
try {
  const cookie = option('cookie');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const slug = (target.pathname + target.search).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'root';
  for (const width of widths) {
    const context = await browser.newContext({
      viewport: {width, height: width < 768 ? 844 : 900},
      deviceScaleFactor: 1,
      colorScheme: args.includes('--dark') ? 'dark' : 'light',
      hasTouch: width < 768
    });
    if (cookie) {
      const [name, ...rest] = cookie.split('=');
      await context.addCookies([{name, value: rest.join('='), domain: target.hostname, path: '/'}]);
    }
    const page = await context.newPage();
    await page.goto(target.href, {waitUntil: 'networkidle', timeout: 30_000});
    const waitFor = option('wait-for');
    if (waitFor) await page.waitForSelector(waitFor, {timeout: 15_000});
    const file = join(outDir, `${slug}-${width}${args.includes('--dark') ? '-dark' : ''}-${stamp}.png`);
    await page.screenshot({path: file, fullPage: true});
    console.log(file);
    await context.close();
  }
} finally {
  await browser.close();
}
