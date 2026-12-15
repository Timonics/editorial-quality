#!/usr/bin/env node
/**
 * Provision a publication end to end so EQ can draft into it and a public
 * frontend (e.g. WideAngle) can read it. Idempotent: re-running it reuses
 * what already exists.
 *
 *   1. Cerberus: register EQ's app for the org (content:write), unless
 *      CERBERUS_APP_ID/CERBERUS_APP_SECRET are already set.
 *   2. Cerberus: client_credentials token -> the org id (token `org` claim).
 *   3. Calliope: find-or-create the blog, its author(s) and categories.
 *   4. EQ: write CERBERUS_APP_ID/SECRET + CALLIOPE_BLOG_ID into .env.local
 *      (only keys that are unset), then `eq-ce client-set` the client.
 *   5. Frontend: set WIDEANGLE_CALLIOPE_BLOG_ID / _BASE_URL in its env file.
 *
 * Secrets are written to files, never printed.
 * --eq-env <file> overrides which EQ env file receives them (default .env.local).
 *
 * Usage (from the EQ repo root, after `npm run build`):
 *   CERBERUS_ADMIN_KEY=... node scripts/provision-publication.mjs \
 *     --org-slug timonics --client-key wideangle --blog-name WideAngle \
 *     --blog-slug wideangle --domain wideangle.example.com \
 *     --author "Jane Doe" --categories "Technology,Science" \
 *     --contact-email ops@example.com \
 *     --frontend-env "../wideangle/.env.local"
 *
 * Cerberus/Calliope URLs come from EQ's .env.local (CERBERUS_TOKEN_URL,
 * CALLIOPE_BASE_URL) unless --cerberus-url / --calliope-url are given.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const { values: args } = parseArgs({
  options: {
    'org-slug': { type: 'string' },
    'client-key': { type: 'string' },
    'blog-name': { type: 'string' },
    'blog-slug': { type: 'string' },
    domain: { type: 'string' },
    author: { type: 'string', multiple: true, default: [] },
    'author-bio': { type: 'string' },
    categories: { type: 'string', default: '' },
    'contact-email': { type: 'string' },
    'frontend-env': { type: 'string' },
    'cerberus-url': { type: 'string' },
    'calliope-url': { type: 'string' },
    'eq-env': { type: 'string', default: '.env.local' },
    'dry-run': { type: 'boolean', default: false },
  },
});

const EQ_ENV_FILE = args['eq-env'];

for (const required of ['org-slug', 'client-key', 'blog-name', 'domain']) {
  if (!args[required]) fail(`--${required} is required`);
}

// ---------------------------------------------------------------- env file
function readEnvFile(path) {
  if (!existsSync(path)) return { text: '', vars: {} };
  const text = readFileSync(path, 'utf8');
  const vars = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=(.*)$/.exec(line);
    if (m) vars[m[1]] = m[2].trim();
  }
  return { text, vars };
}

/** Sets KEY=value in an env file: replaces an active or `# KEY=` placeholder line, else appends. */
function setEnvVar(path, key, value) {
  let { text } = readEnvFile(path);
  const line = `${key}=${value}`;
  const active = new RegExp(`^${key}=.*$`, 'm');
  const placeholder = new RegExp(`^#\\s*${key}=.*$`, 'm');
  if (active.test(text)) text = text.replace(active, line);
  else if (placeholder.test(text)) text = text.replace(placeholder, line);
  else text = `${text}${text.endsWith('\n') || text === '' ? '' : '\n'}${line}\n`;
  if (!args['dry-run']) writeFileSync(path, text);
}

const eqEnv = { ...readEnvFile(EQ_ENV_FILE).vars, ...process.env };
const cerberusUrl = (args['cerberus-url'] ?? originOf(eqEnv.CERBERUS_TOKEN_URL)) || fail('no Cerberus URL');
const calliopeUrl = (args['calliope-url'] ?? eqEnv.CALLIOPE_BASE_URL)?.replace(/\/+$/, '') || fail('no Calliope URL');

function originOf(url) {
  return url ? new URL(url).origin : undefined;
}

// ---------------------------------------------------------------- http
async function http(method, url, { token, json, form } = {}) {
  const headers = { accept: 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  let body;
  if (json) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(json);
  } else if (form) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(form).toString();
  }
  const res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(20_000) });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const err = new Error(`${method} ${new URL(url).pathname} -> ${res.status} ${data?.code ?? ''} ${data?.message ?? text}`.trim());
    err.status = res.status;
    throw err;
  }
  return data;
}

const step = (msg) => console.log(`\n▸ ${msg}`);
const done = (msg) => console.log(`  ✓ ${msg}`);

function fail(msg) {
  console.error(`error: ${msg}`);
  process.exit(1);
}

const slugify = (s) =>
  s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

// ---------------------------------------------------------------- 1. app
step(`Cerberus (${cerberusUrl})`);
let appId = eqEnv.CERBERUS_APP_ID;
let appSecret = eqEnv.CERBERUS_APP_SECRET;
const scope = eqEnv.CERBERUS_APP_SCOPE || 'content:write';

if (appId && appSecret) {
  done(`reusing EQ app ${appId}`);
} else {
  const adminKey = process.env.CERBERUS_ADMIN_KEY || fail('CERBERUS_ADMIN_KEY is required to register the EQ app');
  if (!args['contact-email']) fail('--contact-email is required to register the EQ app');
  if (args['dry-run']) fail('--dry-run cannot register an app (it would print nothing usable)');
  const res = await http('POST', `${cerberusUrl}/v1/apps`, {
    token: adminKey,
    json: {
      name: `EQ (${args['org-slug']})`,
      defaultOrgSlug: args['org-slug'],
      contactEmail: args['contact-email'],
      ttlSeconds: 31_536_000,
      initialScopes: scope,
    },
  });
  appId = res.app.id;
  appSecret = res.apiKey;
  // Persist immediately: the secret is shown once.
  setEnvVar(EQ_ENV_FILE, 'CERBERUS_APP_ID', appId);
  setEnvVar(EQ_ENV_FILE, 'CERBERUS_APP_SECRET', appSecret);
  done(`registered EQ app ${appId} (secret saved to ${EQ_ENV_FILE})`);
}

// ---------------------------------------------------------------- 2. token
const tokenUrl = args['cerberus-url'] ? `${cerberusUrl}/v1/oauth/token` : eqEnv.CERBERUS_TOKEN_URL;
const tok = await http('POST', tokenUrl, {
  form: { grant_type: 'client_credentials', client_id: appId, client_secret: appSecret, scope },
});
const claims = JSON.parse(Buffer.from(tok.access_token.split('.')[1], 'base64url').toString('utf8'));
const orgId = claims.org || fail('the app token has no org claim — was the app bound to an organization?');
if (!String(claims.scope ?? claims.scp ?? '').split(' ').includes('content:write')) {
  fail(`the app token lacks content:write (scope: "${claims.scope ?? claims.scp ?? ''}")`);
}
done(`app token OK — org ${orgId}, scope content:write`);
const token = tok.access_token;

// ---------------------------------------------------------------- 3. calliope
step(`Calliope (${calliopeUrl})`);
const blogSlug = args['blog-slug'] || slugify(args['blog-name']);
const listItems = (page) => page?.items ?? page?.data ?? (Array.isArray(page) ? page : []);

const blogs = listItems(await http('GET', `${calliopeUrl}/v1/blogs?pageSize=100`, { token }));
let blog = blogs.find((b) => b.slug === blogSlug);
if (blog) done(`blog exists: ${blog.name} (${blog.id})`);
else if (args['dry-run']) done(`[dry-run] would create blog ${blogSlug}`);
else {
  blog = await http('POST', `${calliopeUrl}/v1/blogs`, { token, json: { name: args['blog-name'], slug: blogSlug } });
  done(`created blog ${blog.name} (${blog.id})`);
}

if (blog) {
  const base = `${calliopeUrl}/v1/blogs/${blog.id}`;
  const authors = listItems(await http('GET', `${base}/authors?pageSize=100`, { token }));
  for (const name of args.author) {
    const found = authors.find((a) => a.name.trim().toLowerCase() === name.trim().toLowerCase());
    if (found) done(`author exists: ${found.name}`);
    else if (args['dry-run']) done(`[dry-run] would create author ${name}`);
    else {
      const a = await http('POST', `${base}/authors`, { token, json: { name, ...(args['author-bio'] ? { bio: args['author-bio'] } : {}) } });
      done(`created author ${a.name} (${a.id})`);
    }
  }

  const categories = listItems(await http('GET', `${base}/categories?pageSize=100`, { token }));
  for (const name of args.categories.split(',').map((s) => s.trim()).filter(Boolean)) {
    const slug = slugify(name);
    const found = categories.find((c) => c.slug === slug);
    if (found) done(`category exists: ${found.name}`);
    else if (args['dry-run']) done(`[dry-run] would create category ${name}`);
    else {
      const c = await http('POST', `${base}/categories`, { token, json: { name, slug } });
      done(`created category ${c.name} (${c.slug})`);
    }
  }
}

// ---------------------------------------------------------------- 4. EQ
step('EQ');
if (blog) {
  if (!readEnvFile(EQ_ENV_FILE).vars.CALLIOPE_BLOG_ID) {
    setEnvVar(EQ_ENV_FILE, 'CALLIOPE_BLOG_ID', blog.id);
    done(`CALLIOPE_BLOG_ID set in ${EQ_ENV_FILE}`);
  }
  const cliArgs = ['dist/eq-ce/cli.js', 'client-set', args['client-key'], '--tenant', orgId, '--blog', blog.id, '--domain', args.domain, '--cerberus-app-id', appId];
  if (args['dry-run']) done(`[dry-run] would run: node ${cliArgs.join(' ')}`);
  else {
    try {
      const out = execFileSync(process.execPath, cliArgs, {
        env: { ...process.env, EQ_CLIENT_CERBERUS_APP_SECRET: appSecret },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      done(`client configured:\n${out.trimEnd().replace(/^/gm, '    ')}`);
    } catch (e) {
      fail(`eq-ce client-set failed (did you \`npm run build\`?): ${e.stderr || e.message}`);
    }
  }
}

// ---------------------------------------------------------------- 5. frontend
if (blog && args['frontend-env']) {
  step(`Frontend env (${args['frontend-env']})`);
  setEnvVar(args['frontend-env'], 'WIDEANGLE_CALLIOPE_BASE_URL', calliopeUrl);
  setEnvVar(args['frontend-env'], 'WIDEANGLE_CALLIOPE_BLOG_ID', blog.id);
  done('WIDEANGLE_CALLIOPE_BASE_URL / WIDEANGLE_CALLIOPE_BLOG_ID set');
}

console.log(`\nDone. org=${orgId} blog=${blog?.id ?? '(dry-run)'} client=${args['client-key']}`);
