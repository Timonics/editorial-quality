// scripts/measure-human-fp.mjs
//
// False-positive measurement for the deterministic AI-hallmark checkers,
// per the second external review's suggested order: "Run the regexes over
// the writer's own published human articles to measure the false-positive
// rate. If they flag a large share of those, the thresholds are too tight."
//
// Usage: node scripts/measure-human-fp.mjs <corpus.json> [--json]
//
// Runs the SAME analysis functions the smoke test uses (smoke-test-lib.mjs)
// over every article in a writer corpus export (~/.eq-ce/corpus/<uuid>/*.json,
// shape: { writerSlug, articles: [{ title, url, text, ... }] }) and reports,
// per article and in aggregate, what fraction of HUMAN articles each checker
// flags. Hard signals (banned phrases, HARD mirror, structural tells) should
// flag close to 0% of human prose; the SOFT mirror deliberately overlaps
// legitimate factual hedging, so a modest non-zero rate there is expected
// and is surfaced as a warning, never a failure.

import { readFileSync } from 'fs';
import {
  findBannedPhraseHits,
  hasMirrorConstruction,
  hasSoftMirrorConstruction,
  checkStructuralTells,
  buildStructuralTellsWarning,
} from './smoke-test-lib.mjs';

const path = process.argv[2];
if (!path) {
  console.error('Usage: node scripts/measure-human-fp.mjs <corpus.json> [--json]');
  process.exit(1);
}

const corpus = JSON.parse(readFileSync(path, 'utf8'));
const articles = corpus.articles ?? [];
if (articles.length === 0) {
  console.error('No articles in corpus file.');
  process.exit(1);
}

const asJson = process.argv.includes('--json');
const rows = [];
for (const article of articles) {
  const body = article.text ?? '';
  const wordCount = body.split(/\s+/).filter(Boolean).length;
  const structural = checkStructuralTells(body);
  rows.push({
    title: article.title ?? '(untitled)',
    url: article.url ?? '',
    words: wordCount,
    bannedHits: findBannedPhraseHits(body),
    hardMirror: hasMirrorConstruction(body),
    softMirror: hasSoftMirrorConstruction(body),
    structural: structural.passed ? [] : [buildStructuralTellsWarning(structural)].filter(Boolean),
  });
}

const flagged = (predicate) => rows.filter(predicate).length;
const pct = (n) => `${((n / rows.length) * 100).toFixed(1)}%`;

const summary = {
  corpus: corpus.writerSlug ?? path,
  articles: rows.length,
  totalWords: rows.reduce((a, r) => a + r.words, 0),
  flaggedBanned: flagged((r) => r.bannedHits.length > 0),
  flaggedHardMirror: flagged((r) => r.hardMirror),
  flaggedSoftMirror: flagged((r) => r.softMirror),
  flaggedStructural: flagged((r) => r.structural.length > 0),
  flaggedAnyHard: flagged((r) => r.bannedHits.length > 0 || r.hardMirror || r.structural.length > 0),
};

if (asJson) {
  console.log(JSON.stringify({ summary, rows }, null, 2));
} else {
  console.log(`Human-corpus false-positive measurement: ${summary.corpus} (${summary.articles} articles, ${summary.totalWords} words)`);
  console.log('');
  console.log(`  banned phrases flagged:  ${summary.flaggedBanned}/${summary.articles} (${pct(summary.flaggedBanned)})`);
  console.log(`  HARD mirror flagged:     ${summary.flaggedHardMirror}/${summary.articles} (${pct(summary.flaggedHardMirror)})`);
  console.log(`  SOFT mirror flagged:     ${summary.flaggedSoftMirror}/${summary.articles} (${pct(summary.flaggedSoftMirror)}) — warning-only by design`);
  console.log(`  structural tells flagged:${summary.flaggedStructural}/${summary.articles} (${pct(summary.flaggedStructural)})`);
  console.log(`  ANY hard signal:         ${summary.flaggedAnyHard}/${summary.articles} (${pct(summary.flaggedAnyHard)})`);
  console.log('');
  const interesting = rows.filter(
    (r) => r.bannedHits.length > 0 || r.hardMirror || r.structural.length > 0 || r.softMirror,
  );
  if (interesting.length === 0) {
    console.log('No human article triggered any checker.');
  } else {
    console.log('Flagged articles:');
    for (const r of interesting) {
      console.log(`  - ${r.title} (${r.words} words)`);
      for (const hit of r.bannedHits) console.log(`      banned: "${hit}"`);
      if (r.hardMirror) console.log('      HARD mirror construction');
      if (r.softMirror) console.log('      soft mirror variant (warning-only)');
      for (const s of r.structural) console.log(`      structural: ${s}`);
    }
  }
}
