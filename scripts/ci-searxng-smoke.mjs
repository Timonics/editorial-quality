#!/usr/bin/env node
/**
 * CI smoke test: run the COMPILED SearxngSearchAdapter (dist/) against a
 * live SearXNG instance and assert the result mapping holds — non-empty
 * results, http(s) URLs only, string title/content fields. Exercises our
 * exact adapter code path (URL safety filter, dedupe, maxResults) instead
 * of just probing SearXNG with curl.
 *
 * Used by the CI "SearXNG search smoke" job (.github/workflows/ci.yml); also
 * runnable locally once an instance is up:
 *   SEARXNG_BASE_URL=http://localhost:8080 node scripts/ci-searxng-smoke.mjs
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { SearxngSearchAdapter } = require('../dist/drafting/infrastructure/search/searxng-search.adapter.js');

const baseUrl = process.env.SEARXNG_BASE_URL ?? 'http://localhost:8080';

const adapter = new SearxngSearchAdapter(
  { searxng: { baseUrl } },
  { setContext() {}, info() {}, warn() {}, error() {}, debug() {} },
);

const QUERIES = ['github actions docker services', 'self hosted metasearch engine searxng'];

let failures = 0;
for (const query of QUERIES) {
  try {
    const results = await adapter.search(query, 5);
    if (results.length === 0) {
      console.error(`FAIL "${query}": zero results`);
      failures++;
      continue;
    }
    const bad = results.filter(
      (r) =>
        typeof r.title !== 'string' ||
        typeof r.content !== 'string' ||
        !/^https?:\/\//.test(r.url),
    );
    if (bad.length > 0) {
      console.error(`FAIL "${query}": ${bad.length} malformed results`, bad);
      failures++;
      continue;
    }
    console.log(`OK   "${query}": ${results.length} results, first: ${results[0].title} (${results[0].url})`);
  } catch (e) {
    console.error(`FAIL "${query}": ${e.message}`);
    failures++;
  }
}

if (failures > 0) {
  console.error(`\n${failures} query(s) failed against ${baseUrl}`);
  process.exit(1);
}
console.log(`\nAll queries passed against ${baseUrl}`);
