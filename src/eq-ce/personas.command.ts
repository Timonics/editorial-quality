/**
 * eq-ce personas — per-writer persona sanity check (ZIN-5200 / EQ-CE-10).
 *
 * The P2 gate before P3: if a pair of writers' style vectors are a
 * genuine statistical outlier (more than SIGMA_COLLAPSE_THRESHOLD
 * standard deviations below this population's own mean pairwise
 * distance), the persona-matching approach in P3 is undermined for
 * that pair, so the CLI exits with code 4 (upstream rejection) and the
 * project pauses per PRD §"Risk #5".
 *
 * Methodology note (2026-08-11): the original design flagged collapse
 * on a single fixed threshold (min pairwise distance < 0.10) on raw
 * features. Live data showed that threshold was never calibrated —
 * EVERY pair among 18 real pilot-site writers scored 3x below it, not just
 * the closest one, because raw structural features (sentence/paragraph
 * length) get homogenized by shared house style regardless of who's
 * writing, swamping the discursive features that actually carry voice.
 * Fixed by normalizing features first (style-vector.ts's
 * normalizeVectors) and flagging only genuine population-relative
 * outliers (distance.ts's evaluatePersonas) instead of a fixed number.
 *
 * Reads the real writer corpus from Calliope via writer-corpus.ts.
 */

import { CommonFlags, withRunLifecycle } from './common';
import { RunLogger } from './run-logger';
import {
  vectorsByWriter,
  normalizeVectors,
  type StyleVector,
  type Article,
} from './style-vector';
import {
  pairwiseDistanceMatrix,
  evaluatePersonas,
  SIGMA_COLLAPSE_THRESHOLD,
  MIN_WRITERS_FOR_STATISTICAL_CHECK,
  type RankedPair,
} from './distance';
import { loadWriterVectors } from './writer-corpus';

interface PersonasResult {
  site: string;
  sigmaThreshold: number;
  minWritersRequired: number;
  writerCount: number;
  articleCount: number;
  /** Raw [0,1]-ish features, as actually measured — for inspection. */
  vectors: Record<string, StyleVector>;
  /** Z-scored across this population — what the distance matrix below is computed from. */
  normalizedVectors: Record<string, StyleVector>;
  distanceMatrix: Record<string, Record<string, number>>;
  distanceStats: { mean: number; stddev: number } | null;
  pairs: RankedPair[];
  minDistance: RankedPair | null;
  passes: boolean;
  result: 'ok' | 'collapse' | 'insufficient_data';
}

/**
 * Pretty-print the (normalized) distance matrix as a fixed-width table.
 *
 * Real writer names on this blog exceed the column width ("Charlotte
 * Azoulay", "Nika Shakhnazarova" — 17-18 chars) — found while
 * checking a review comment that the old version (header sliced to
 * width, data cells only padded, no separator between any cells)
 * ran a truncated header name straight into the next column with no
 * visual break at all ("Charlotte AzVT..."), unreadable, not just
 * misaligned. Every cell — header or data — now goes through the
 * same truncate-with-ellipsis-then-pad logic, with an explicit ' | '
 * separator between all of them regardless of content length.
 */
function printMatrix(
  matrix: Map<string, Map<string, number>>,
  names: string[],
): string {
  const width = 10;
  const cell = (text: string): string => {
    const truncated = text.length > width ? text.slice(0, width - 1) + '…' : text;
    return truncated.padEnd(width);
  };
  const lines: string[] = [];
  const colHeader = ' '.repeat(width);
  lines.push([colHeader, ...names.map((n) => cell(n))].join(' | '));
  for (const row of names) {
    const cols = names.map((col) => {
      const d = matrix.get(row)?.get(col) ?? 0;
      return cell(d.toFixed(3));
    });
    lines.push([cell(row), ...cols].join(' | '));
  }
  return lines.join('\n');
}

/**
 * The action body for the personas subcommand. Wired inline in cli.ts.
 */
async function personasAction(flags: CommonFlags): Promise<PersonasResult> {
  const { writers, articlesByWriter } = await loadWriterVectors(flags.site);

  const allArticles: Article[] = [];
  for (const arts of articlesByWriter.values()) {
    allArticles.push(...arts);
  }
  const rawVectors = vectorsByWriter(allArticles);
  const normalized = normalizeVectors(rawVectors);
  const matrix = pairwiseDistanceMatrix(normalized);
  const verdict = evaluatePersonas(matrix, writers.length);
  const articleCount = allArticles.length;

  const toObj = (vecs: Map<string, StyleVector>): Record<string, StyleVector> => {
    const obj: Record<string, StyleVector> = {};
    for (const [name, vec] of vecs.entries()) obj[name] = vec;
    return obj;
  };
  const matrixObj: Record<string, Record<string, number>> = {};
  for (const [a, row] of matrix.entries()) {
    matrixObj[a] = {};
    for (const [b, dist] of row.entries()) matrixObj[a][b] = dist;
  }

  const result: PersonasResult = {
    site: flags.site,
    sigmaThreshold: SIGMA_COLLAPSE_THRESHOLD,
    minWritersRequired: MIN_WRITERS_FOR_STATISTICAL_CHECK,
    writerCount: writers.length,
    articleCount,
    vectors: toObj(rawVectors),
    normalizedVectors: toObj(normalized),
    distanceMatrix: matrixObj,
    distanceStats: verdict.distanceStats,
    pairs: verdict.pairs,
    minDistance: verdict.minDistance,
    passes: verdict.passes,
    result: verdict.status,
  };

  if (!verdict.passes) {
    const message =
      verdict.status === 'insufficient_data'
        ? `Personas check inconclusive: only ${writers.length} eligible writers, need >= ${MIN_WRITERS_FOR_STATISTICAL_CHECK} ` +
          `for a statistically meaningful population baseline. Closest pair regardless: ` +
          `${verdict.minDistance?.writerA} vs ${verdict.minDistance?.writerB} (distance ${verdict.minDistance?.distance.toFixed(4)}). ` +
          `Add more eligible writers before trusting a PASS or COLLAPSE verdict here.`
        : `Personas collapse: ${verdict.pairs.filter((p) => p.flagged).length} pair(s) more than ${SIGMA_COLLAPSE_THRESHOLD}σ ` +
          `below the population mean (closest: ${verdict.minDistance?.writerA} vs ${verdict.minDistance?.writerB}, ` +
          `${verdict.minDistance?.sigma?.toFixed(2)}σ). Project pauses before P3.`;
    const err = new Error(message);
    // Attach the full result (vectors, distance matrix, ranked pairs) so
    // --json can still print it on a rejection — without this,
    // diagnosing *why* it collapsed requires re-running outside the CLI.
    (err as Error & { code?: number; data?: unknown }).code = 4;
    (err as Error & { code?: number; data?: unknown }).data = result;
    throw err;
  }

  return result;
}

/**
 * Wrap the personas action in withRunLifecycle so it matches the
 * pattern used by other subcommands (run logger, exit codes, JSON output).
 */
export function personasLifecycle() {
  return withRunLifecycle(
    'personas',
    new RunLogger(),
    personasAction,
    (result: unknown, flags: CommonFlags) => {
      const r = result as PersonasResult;
      const verdict = r.result === 'ok' ? 'PASS' : r.result === 'collapse' ? 'COLLAPSE' : 'INSUFFICIENT_DATA';
      const statsInfo = r.distanceStats
        ? `mean=${r.distanceStats.mean.toFixed(4)} stddev=${r.distanceStats.stddev.toFixed(4)}`
        : `not computed (need >= ${r.minWritersRequired} writers)`;
      const closestLines = r.pairs
        .slice(0, 5)
        .map((p) => {
          const sigmaStr = p.sigma === null ? 'n/a' : `${p.sigma.toFixed(2)}σ`;
          const flag = p.flagged ? '  [FLAGGED]' : '';
          return `    ${p.writerA} <-> ${p.writerB}   distance=${p.distance.toFixed(4)}   sigma=${sigmaStr}${flag}`;
        })
        .join('\n');
      const names = Object.keys(r.distanceMatrix).sort();
      const matrixStr =
        names.length > 0
          ? `\n\nFull distance matrix (normalized cosine distance):\n${printMatrix(
              new Map(
                names.map((a) => [
                  a,
                  new Map(Object.entries(r.distanceMatrix[a] ?? {})),
                ]),
              ),
              names,
            )}`
          : '';
      return [
        `persona sanity for site=${flags.site}: ${verdict}`,
        `  writers:          ${r.writerCount}`,
        `  articles:         ${r.articleCount}`,
        `  sigma threshold:  ${r.sigmaThreshold.toFixed(1)}σ below population mean`,
        `  distance stats:   ${statsInfo}`,
        `  closest pairs (most similar first):`,
        closestLines,
        matrixStr,
      ].join('\n');
    },
  );
}
