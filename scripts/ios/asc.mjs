#!/usr/bin/env node
// A small App Store Connect API client for the TestFlight script. It uses only Node's standard library.
//
//   node scripts/ios/asc.mjs bundle-id <identifier> <name>   registers the bundle ID unless it exists
//   node scripts/ios/asc.mjs app <identifier>                prints the app record's ID, or fails
//   node scripts/ios/asc.mjs builds <identifier>             lists the app's latest builds
//
// Reads ASC_KEY_ID, ASC_ISSUER_ID and (optionally) ASC_KEY_PATH from the environment; the TestFlight
// script loads them from ~/.config/beacon/appstore.env. Neither the key nor the token is ever printed.

import { sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const API = 'https://api.appstoreconnect.apple.com/v1';

function fail(message) {
  console.error(`asc: ${message}`);
  process.exit(1);
}

function env(name) {
  const value = process.env[name];
  if (!value) fail(`${name} is not set (see scripts/ios/README.md)`);
  return value;
}

const base64url = (data) => Buffer.from(data).toString('base64url');

/** A 20-minute ES256 token, the longest App Store Connect accepts. */
function token() {
  const keyId = env('ASC_KEY_ID');
  const issuer = env('ASC_ISSUER_ID');
  const keyPath =
    process.env.ASC_KEY_PATH ?? join(homedir(), '.appstoreconnect', 'private_keys', `AuthKey_${keyId}.p8`);
  let key;
  try {
    key = readFileSync(keyPath, 'utf8');
  } catch {
    fail(`can't read the API key at ${keyPath}`);
  }
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' }));
  const claims = base64url(JSON.stringify({ iss: issuer, iat: now, exp: now + 1200, aud: 'appstoreconnect-v1' }));
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `${header}.${claims}.${base64url(signature)}`;
}

async function call(method, path, body) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  const json = text ? JSON.parse(text) : {};
  if (!response.ok) {
    const errors = (json.errors ?? []).map((e) => `${e.title}: ${e.detail}`).join('; ');
    fail(`${method} ${path.split('?')[0]} returned ${response.status}${errors ? ` (${errors})` : ''}`);
  }
  return json;
}

const query = (params) => new URLSearchParams(params).toString();

async function findApp(identifier) {
  const { data } = await call('GET', `/apps?${query({ 'filter[bundleId]': identifier })}`);
  return data.find((app) => app.attributes.bundleId === identifier);
}

const [command, ...args] = process.argv.slice(2);

switch (command) {
  case 'bundle-id': {
    const [identifier, name] = args;
    if (!identifier || !name) fail('usage: bundle-id <identifier> <name>');
    const { data } = await call('GET', `/bundleIds?${query({ 'filter[identifier]': identifier })}`);
    const existing = data.find((b) => b.attributes.identifier === identifier);
    if (existing) {
      console.log(`Bundle ID ${identifier} is already registered (${existing.id}).`);
      break;
    }
    const created = await call('POST', '/bundleIds', {
      data: { type: 'bundleIds', attributes: { identifier, name, platform: 'IOS' } },
    });
    console.log(`Registered bundle ID ${identifier} (${created.data.id}).`);
    break;
  }
  case 'app': {
    const [identifier] = args;
    if (!identifier) fail('usage: app <identifier>');
    const app = await findApp(identifier);
    if (!app) fail(`no App Store Connect app uses ${identifier} yet; create it in App Store Connect first`);
    console.log(`${app.id} ${app.attributes.name}`);
    break;
  }
  case 'builds': {
    const [identifier] = args;
    if (!identifier) fail('usage: builds <identifier>');
    const app = await findApp(identifier);
    if (!app) fail(`no App Store Connect app uses ${identifier} yet`);
    const params = query({
      'filter[app]': app.id,
      sort: '-uploadedDate',
      limit: '10',
      include: 'preReleaseVersion',
      'fields[builds]': 'version,uploadedDate,processingState,expired,preReleaseVersion',
      'fields[preReleaseVersions]': 'version',
    });
    const { data, included = [] } = await call('GET', `/builds?${params}`);
    const versions = new Map(included.map((v) => [v.id, v.attributes.version]));
    if (data.length === 0) console.log('No builds yet.');
    for (const build of data) {
      const { version, uploadedDate, processingState, expired } = build.attributes;
      const marketing = versions.get(build.relationships?.preReleaseVersion?.data?.id) ?? '?';
      console.log(`${marketing} (${version})  ${processingState}${expired ? ' expired' : ''}  ${uploadedDate}`);
    }
    break;
  }
  default:
    fail('usage: asc.mjs bundle-id <identifier> <name> | app <identifier> | builds <identifier>');
}
