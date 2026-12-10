/**
 * Hand-rolled vowel-cluster syllable counter — no new npm dependency.
 * Same "honest, cheap heuristic, documented limitation" house style as
 * style-vector.ts's PASSIVE_RE (~85-90% accurate against a real
 * syllabifier, which is fine for scoring against a target range, not
 * exact phonetic transcription). If more accuracy is ever needed,
 * swap the body of this function for the `syllable` npm package —
 * same signature, callers don't change.
 */
export function countSyllables(word: string): number {
  const w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (w.length === 0) return 0;
  if (w.length <= 3) return 1;

  const reduced = w.replace(/(?:[^aeiouy]e|es|ed)$/, '').replace(/^y/, '');
  const groups = reduced.match(/[aeiouy]{1,2}/g);
  return groups ? Math.max(1, groups.length) : 1;
}
