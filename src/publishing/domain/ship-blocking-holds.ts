/**
 * Ship-blocking holds (batch B4) — the single source of truth for which
 * DraftJob.holds values refuse publishing.
 *
 * A hold means the pipeline flagged a ship-stopper class of defect:
 * verbatim plagiarism that survived every automated repair, an
 * incomplete span repair, a research collapse (zero retrieved evidence),
 * a claim ledger citing sources never retrieved (fabricated), or leftover
 * AI-hallmark constructions after the repair loop. A draft carrying any of
 * these must not reach the blog through ANY ship path — the publish use case,
 * the eq-ce ship CLI, or the dashboard — until a human resolves the
 * underlying issue.
 *
 * 'hallmark-fail' note: added because review kept flagging shipped drafts
 * whose bodies still carried AI-hallmark phrasing the deterministic check
 * had caught — the rewrite budget spent, the warning was ignored, and the
 * draft shipped anyway. Like research-collapse, the job completes (the text
 * may be salvageable by a human), but the hold refuses every ship path.
 *
 * 'technical-accuracy-fail' note: same class as hallmark-fail. The
 * technical-accuracy gate (absolute language in procedure sentences,
 * how-to sections missing a confirm/fallback step) spent its dedicated
 * repair budget and still failed on the shipped attempt — a wrong
 * settings path or a promised "only route" must be re-verified by a
 * human before the draft can ship.
 *
 * 'plagiarism-fail' note: since batch B4 the drafting pipeline never
 * COMPLETES a job with unresolved plagiarism (it throws a retryable
 * error and eventually FAILEDs instead), so the value no longer appears
 * on new job records. It stays in this set so legacy job records,
 * manifests, and saved draft JSON written before B4 still cannot ship.
 *
 * 'absence-claim-fabrication' note: same class as hallmark-fail. The
 * absence-claim sweep (2026-11, live iOS 27.2 failure — fabricated
 * negatives like "no confirmed release date" weeks after release) spent
 * the revision budget and contradicted claims still sit in the shipped
 * body — a fabricated negative is factually wrong even though it reads
 * as caution, so a human must fix it before the draft can ship.
 */
export const SHIP_BLOCKING_HOLDS: readonly string[] = [
  'plagiarism-fail',
  'repair-failed',
  'research-collapse',
  'fabricated-ledger-sources',
  'hallmark-fail',
  'technical-accuracy-fail',
  'absence-claim-fabrication',
];

/**
 * The subset of `holds` that blocks shipping, in the order given. Empty
 * array (undefined/null input, or only non-blocking values) means the
 * draft may proceed.
 */
export function findBlockingHolds(holds: readonly string[] | null | undefined): string[] {
  if (!holds || holds.length === 0) return [];
  const blocking = new Set(SHIP_BLOCKING_HOLDS);
  return holds.filter((h) => blocking.has(h));
}
