/**
 * A hardened sentence splitter for absolute (not population-relative)
 * scoring. style-vector.ts's own splitSentences over-splits on
 * abbreviations and decimals ("Dr. Smith", "U.S. officials", "$4.2
 * billion" all get chopped into false sentence boundaries) — harmless
 * there because features are z-scored across a population of writers
 * (a systematic bias cancels out, see normalizeVectors's own doc
 * comment), but directly corrupts average_sentence_length/
 * readability_grade/flesch_reading_ease here, which score ONE article
 * against an absolute target range with no population to cancel
 * against. Concrete failure without this guard: an article that uses
 * "U.S." three times or cites four dollar amounts gets its sentences
 * over-split, average sentence length artificially deflated, and
 * looks "choppy" even if it reads fine.
 *
 * Fix: temporarily replace the "." in known abbreviations/decimals
 * with a placeholder before splitting, then restore it.
 *
 * Multi-period initialisms (U.S.A., D.C., N.Y.C.) are a distinct case
 * from single-period titles (Dr., Mr.): a fixed list of specific
 * strings like "U.S" only ever protects the FIRST period it matches,
 * leaving a trailing one (the "A." in "U.S.A.") free to cause a false
 * split. `INITIALISM_RE` instead matches the whole run of 2+
 * single-capital-letter-then-period groups generically, so every
 * period inside it gets guarded, not just the first.
 */
const KNOWN_ABBREV_RE = /\b(Mr|Mrs|Ms|Dr|Jr|Sr|St|Prof|Rep|Sen|Gov|Gen|Lt|Col|vs|etc|Ph\.D|e\.g|i\.e)\./gi;
const DECIMAL_RE = /(\d)\.(\d)/g;
const INITIALISM_RE = /\b(?:[A-Z]\.){2,}/g;
/** A token vanishingly unlikely to occur in real prose — NOT a plain space, which would corrupt every real space in the sentence on restore. */
const PERIOD_PLACEHOLDER = ' DOT ';

export function splitSentencesGuarded(text: string): string[] {
  const guarded = text
    .replace(KNOWN_ABBREV_RE, (_match, abbrev) => `${abbrev}${PERIOD_PLACEHOLDER}`)
    .replace(DECIMAL_RE, (_match, digitsBefore, digitsAfter) => `${digitsBefore}${PERIOD_PLACEHOLDER}${digitsAfter}`)
    .replace(INITIALISM_RE, (run: string) => run.replace(/\./g, PERIOD_PLACEHOLDER));

  const sentences = guarded
    .replace(/([.!?])\s+/g, '$1\n')
    .split(/\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  return sentences.map((s) => s.split(PERIOD_PLACEHOLDER).join('.'));
}
