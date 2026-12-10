/**
 * Specs for the deterministic technical-accuracy gate.
 *
 * Two layers of checks:
 *   - absolute-language: a sentence carries an absolute word ("only",
 *     "all", "must", "guaranteed", "available now", "will arrive",
 *     "fixes the issue") AND a procedure cue. Both cues must match
 *     together, so plain-English uses of "only" don't flag.
 *   - how-to completeness: each how-to section (headings + numbered
 *     lists) must include a Confirm step and an "if unavailable"
 *     fallback. Missing either is a gap.
 *   - prerequisites (reader-action standard): each how-to section must
 *     state what it applies to (device/OS/version, eligibility or scope
 *     phrasing) somewhere in heading + body. A wholly scope-silent
 *     procedure flags.
 *   - time-decay (reader-action standard): time-relative framings ("as of
 *     mid-October", "last week", "six weeks away") flag; absolute dates
 *     and "today" do not.
 */
import {
  buildTechnicalAccuracyFeedback,
  buildTechnicalAccuracyWarning,
  checkTechnicalAccuracy,
  findAbsoluteLanguage,
  findHowToGaps,
  findHowToSequences,
  findMissingPrerequisites,
  findTimeDecayPhrases,
  isHowToSequence,
  READER_ACTION_GATE_INSTRUCTION,
  splitSentences,
} from './technical-accuracy';

describe('splitSentences', () => {
  it('splits on terminal punctuation and keeps the trailing sentence', () => {
    expect(splitSentences('Click only Settings > Update. Verify restart required.')).toEqual([
      'Click only Settings > Update.',
      'Verify restart required.',
    ]);
  });

  it('returns a single sentence when the body has no terminal punctuation', () => {
    expect(splitSentences('Open Settings > Update')).toEqual(['Open Settings > Update']);
  });

  it('returns an empty array for an empty body', () => {
    expect(splitSentences('')).toEqual([]);
  });
});

describe('findAbsoluteLanguage', () => {
  it('flags a procedure sentence that uses "only" as a route claim', () => {
    const body =
      'Microsoft has confirmed the deadline. Settings > Update is the only route to install 24H2.';
    const hits = findAbsoluteLanguage(body);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.word).toBe('only');
    expect(hits[0]?.sentence.toLowerCase()).toContain('only route');
  });

  it('does NOT flag "only" used as a non-procedure modifier', () => {
    // "only" in "only the US model" is not a procedure claim.
    const body = 'Only the US model of the device is affected by the rollout.';
    expect(findAbsoluteLanguage(body)).toEqual([]);
  });

  it('flags every absolute word in the same procedure sentence', () => {
    const body =
      'This update is guaranteed to install only via Windows Update. All users must restart.';
    const hits = findAbsoluteLanguage(body);
    const words = hits.map((h) => h.word).sort();
    expect(words).toEqual(expect.arrayContaining(['only', 'guaranteed', 'all', 'must']));
  });

  it('flags "available now" and "fixes the issue" multi-word phrases inside procedure sentences', () => {
    // Each multi-word phrase must be inside a procedure sentence (one with
    // a verb like "Open" or "Click"). The conjunction requires both a
    // procedure cue AND an absolute word in the same sentence.
    const body =
      'Microsoft confirmed the rollout. ' +
      'Open Settings > Update — the patch is available now. ' +
      'Click Restart — the patch fixes the issue for all users.';
    const hits = findAbsoluteLanguage(body);
    const words = hits.map((h) => h.word).sort();
    expect(words).toEqual(expect.arrayContaining(['available now', 'fixes the issue']));
  });

  it('does not flag a body that has no procedure cues', () => {
    const body = 'The market reacted strongly. The new model is only available in the US.';
    expect(findAbsoluteLanguage(body)).toEqual([]);
  });

  it('returns hits in document order with stable sentence indexes', () => {
    const body =
      'Open Settings. You must restart. Verify the version. The patch fixes the issue for all users.';
    const hits = findAbsoluteLanguage(body);
    expect(hits.length).toBeGreaterThan(0);
    for (let i = 1; i < hits.length; i++) {
      expect(hits[i]?.sentenceIndex).toBeGreaterThanOrEqual(hits[i - 1]?.sentenceIndex);
    }
  });
});

describe('findHowToSequences', () => {
  it('detects an `##` heading followed by a list of steps', () => {
    const body = [
      '## How to install 24H2',
      '1. Open Settings.',
      '2. Click Update & Security.',
      '3. Restart your PC.',
    ].join('\n');
    const seqs = findHowToSequences(body);
    expect(seqs).toHaveLength(1);
    expect(seqs[0]?.heading).toBe('How to install 24H2');
  });

  it('detects a top-level numbered list with no heading', () => {
    const body = ['1. Open Settings.', '2. Click Update & Security.', '3. Restart.'].join('\n');
    const seqs = findHowToSequences(body);
    expect(seqs).toHaveLength(1);
    expect(seqs[0]?.heading).toMatch(/^steps \d+–\d+$/);
  });

  it('does not detect a single-item list as a sequence', () => {
    const body = ['1. Open Settings.'].join('\n');
    expect(findHowToSequences(body)).toEqual([]);
  });

  it('returns multiple sequences when there are multiple headings', () => {
    const body = [
      '## Install 24H2',
      'Open Settings > Update.',
      '',
      '## Verify the install',
      'Open Settings > About.',
    ].join('\n');
    const seqs = findHowToSequences(body);
    expect(seqs).toHaveLength(2);
    expect(seqs[0]?.heading).toBe('Install 24H2');
    expect(seqs[1]?.heading).toBe('Verify the install');
  });
});

describe('isHowToSequence', () => {
  it('identifies a section whose heading contains an action verb', () => {
    expect(isHowToSequence('How to install 24H2', 'any body')).toBe(true);
    expect(isHowToSequence('Reset your device', 'any body')).toBe(true);
  });

  it('identifies a section whose body has 3+ imperative lines', () => {
    const body = ['Open Settings.', 'Click Update.', 'Restart your PC.'].join('\n');
    expect(isHowToSequence('Background', body)).toBe(true);
  });

  it('does not classify a non-action section as a how-to', () => {
    expect(isHowToSequence('What changed', 'The rollout is wider this quarter.')).toBe(false);
  });
});

describe('findHowToGaps', () => {
  it('flags a how-to section that has no Confirm step', () => {
    // "Verify the version shows 24H2." is a confirm step. The body has the
    // "if the option is not there" fallback, so only 'confirm' is missing.
    // The test name was misleading; the test exercises the
    // "no-confirm" path. (The spec is: missing[] lists what's absent.)
    const body = [
      '## Install 24H2',
      '1. Open Settings > Update.',
      '2. Click Check for updates.',
      '3. If the option is not there, contact your IT admin.',
    ].join('\n');
    const gaps = findHowToGaps(body);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.heading).toBe('Install 24H2');
    expect(gaps[0]?.missing).toEqual(['confirm']);
  });

  it('flags a how-to section that has no "if unavailable" fallback', () => {
    // "Verify the version shows 24H2." is a confirm step. The body has
    // no "if unavailable" cue, so only 'if-unavailable' is missing.
    const body = [
      '## Install 24H2',
      '1. Open Settings > Update.',
      '2. Click Check for updates.',
      '3. Verify the version shows 24H2.',
    ].join('\n');
    const gaps = findHowToGaps(body);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.heading).toBe('Install 24H2');
    expect(gaps[0]?.missing).toEqual(['if-unavailable']);
  });

  it('flags both when a how-to has neither Confirm nor "if unavailable"', () => {
    const body = [
      '## Install 24H2',
      '1. Open Settings > Update.',
      '2. Click Check for updates.',
    ].join('\n');
    const gaps = findHowToGaps(body);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.missing).toEqual(expect.arrayContaining(['confirm', 'if-unavailable']));
  });

  it('passes a how-to with both Confirm and "if unavailable"', () => {
    // "Verify the version shows 24H2." matches the bare "verify" cue (a
    // confirm step in a how-to). The fallback "If you don't see 24H2"
    // matches "if you don't see". Both cues present, no gaps.
    const body = [
      '## Install 24H2',
      '1. Open Settings > Update.',
      '2. Click Check for updates.',
      '3. Verify the version shows 24H2.',
      '4. If you don\'t see 24H2, contact your IT admin.',
    ].join('\n');
    expect(findHowToGaps(body)).toEqual([]);
  });

  it('does not flag non-how-to sections (background, news)', () => {
    const body = [
      '## What changed',
      'Microsoft has confirmed the 24H2 deadline.',
    ].join('\n');
    expect(findHowToGaps(body)).toEqual([]);
  });
});

describe('checkTechnicalAccuracy', () => {
  it('returns a clean result on a passing body', () => {
    const body = [
      'Microsoft has confirmed the 24H2 deadline.',
      '## How to install 24H2',
      '1. Open Settings > Update.',
      '2. Click Check for updates.',
      '3. Verify the version shows 24H2.',
      '4. If you don\'t see 24H2, contact your IT admin.',
    ].join('\n');
    const result = checkTechnicalAccuracy(body);
    expect(result.passed).toBe(true);
    expect(result.absoluteLanguageHits).toEqual([]);
    expect(result.howToGaps).toEqual([]);
  });

  it('returns a failing result when a procedure claim uses absolute language', () => {
    const body = 'Open Settings > Update. The update is the only route to install 24H2.';
    const result = checkTechnicalAccuracy(body);
    expect(result.passed).toBe(false);
    expect(result.absoluteLanguageHits.length).toBeGreaterThan(0);
    expect(result.absoluteLanguageHits[0]?.word).toBe('only');
  });

  it('returns a failing result when a how-to has missing confirm or fallback', () => {
    const body = [
      '## Reset your device',
      '1. Open Settings.',
      '2. Click System.',
      '3. Click Reset.',
    ].join('\n');
    const result = checkTechnicalAccuracy(body);
    expect(result.passed).toBe(false);
    expect(result.howToGaps.length).toBeGreaterThan(0);
  });

  it('treats an empty body as not applicable (rulesParsed=0 → passed=true)', () => {
    const result = checkTechnicalAccuracy('');
    expect(result.rulesParsed).toBe(0);
    expect(result.passed).toBe(true);
  });
});

describe('buildTechnicalAccuracyWarning', () => {
  it('returns null on a passing result', () => {
    expect(
      buildTechnicalAccuracyWarning(checkTechnicalAccuracy('Plain prose, no procedure.')),
    ).toBeNull();
  });

  it('returns null on a zero-rule result (empty body)', () => {
    expect(buildTechnicalAccuracyWarning(checkTechnicalAccuracy(''))).toBeNull();
  });

  it('renders an absolute-language hit into the warning string', () => {
    // Single sentence with a procedure cue + an absolute word: the
    // conjunction fires. "fix the issue" is a substring of "fixes the
    // issue" so the multi-word phrase also matches.
    const result = checkTechnicalAccuracy(
      'Open Settings > Update — the patch is the only way to fix the issue for all users.',
    );
    const warning = buildTechnicalAccuracyWarning(result) ?? '';
    expect(warning).toContain('Technical accuracy gate');
    expect(warning).toContain('absolute-language');
    expect(warning.toLowerCase()).toMatch(/only|fixes/);
  });

  it('truncates at MAX_HITS with a "(+N more)" suffix when many hits exist', () => {
    // Five procedure sentences, each carrying the absolute word "only"
    // in the SAME sentence as a procedure cue. The conjunction fires
    // five times; MAX_HITS = 3, so the warning lists 3 and adds
    // "(+2 more)".
    const sentences = [
      'Open Settings — the patch is the only way.',
      'Open Update — the patch is the only route.',
      'Click Check — the patch is the only method.',
      'Click Restart — the patch is the only path.',
      'Verify version — the patch is the only step.',
    ].join(' ');
    const warning = buildTechnicalAccuracyWarning(checkTechnicalAccuracy(sentences)) ?? '';
    expect(warning).toContain('+2 more');
  });

  it('renders a how-to gap into the warning string', () => {
    const body = [
      '## Install 24H2',
      '1. Open Settings > Update.',
      '2. Click Check for updates.',
    ].join('\n');
    const warning = buildTechnicalAccuracyWarning(checkTechnicalAccuracy(body)) ?? '';
    expect(warning).toContain('Technical accuracy gate');
    expect(warning).toContain('how-to');
    expect(warning).toContain('Install 24H2');
  });
});

describe('buildTechnicalAccuracyFeedback', () => {
  it('returns null on a passing result', () => {
    expect(
      buildTechnicalAccuracyFeedback(checkTechnicalAccuracy('Plain prose, no procedure.')),
    ).toBeNull();
  });

  it('returns null on a zero-rule result (empty body)', () => {
    expect(buildTechnicalAccuracyFeedback(checkTechnicalAccuracy(''))).toBeNull();
  });

  it('renders absolute-language hits as numbered fix items for the reviser', () => {
    const result = checkTechnicalAccuracy(
      'Open Settings > Update — the patch is the only way to install 24H2.',
    );
    const feedback = buildTechnicalAccuracyFeedback(result) ?? '';
    expect(feedback).toContain('TECHNICAL ACCURACY');
    expect(feedback).toMatch(/1\. /);
    expect(feedback).toContain('absolute language');
    expect(feedback).toContain('only');
    // House rule: no em/en-dashes in model-facing feedback strings.
    expect(feedback).not.toContain('—');
    expect(feedback).not.toContain('–');
  });

  it('renders a missing confirm step and a missing fallback as separate items', () => {
    const body = ['## Install 24H2', '1. Open Settings > Update.', '2. Click Check for updates.'].join(
      '\n',
    );
    const feedback = buildTechnicalAccuracyFeedback(checkTechnicalAccuracy(body)) ?? '';
    expect(feedback).toContain('success check');
    expect(feedback).toContain('fallback');
    expect(feedback).toContain('Install 24H2');
    expect(feedback).not.toContain('—');
    expect(feedback).not.toContain('–');
  });
});

describe('findMissingPrerequisites', () => {
  it('flags a how-to section that never states device, version or eligibility', () => {
    const body = [
      '## Install the update',
      '1. Open Settings.',
      '2. Click Update & Security.',
      '3. Restart your PC.',
    ].join('\n');
    const gaps = findMissingPrerequisites(body);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.heading).toBe('Install the update');
  });

  it('passes when the section opens with an "Applies to" scope line', () => {
    const body = [
      '## Install the update',
      'Applies to Windows 11 24H2 on devices enrolled in the Release Preview channel.',
      '1. Open Settings.',
      '2. Click Update & Security.',
      '3. Restart your PC.',
    ].join('\n');
    expect(findMissingPrerequisites(body)).toEqual([]);
  });

  it('passes when the heading itself carries a version string ("Install 24H2")', () => {
    const body = [
      '## Install 24H2',
      '1. Open Settings.',
      '2. Click Update & Security.',
      '3. Restart your PC.',
    ].join('\n');
    expect(findMissingPrerequisites(body)).toEqual([]);
  });

  it('passes on an eligibility phrase like "requires" anywhere in the section', () => {
    const body = [
      '## Install the update',
      '1. Open Settings.',
      '2. This route requires an admin account.',
      '3. Restart your PC.',
    ].join('\n');
    expect(findMissingPrerequisites(body)).toEqual([]);
  });

  it('does not flag non-how-to sections', () => {
    const body = ['## What changed', 'Microsoft has confirmed the rollout.'].join('\n');
    expect(findMissingPrerequisites(body)).toEqual([]);
  });
});

describe('findTimeDecayPhrases', () => {
  it('flags "as of mid-..." framings', () => {
    const hits = findTimeDecayPhrases('As of mid-October 2026, the rollout is live.');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.phrase).toBe('as of mid');
  });

  it('flags relative distance framings like "six weeks away"', () => {
    const hits = findTimeDecayPhrases('The feature is six weeks away.');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.phrase).toBe('weeks away');
  });

  it('does NOT flag absolute dates', () => {
    expect(findTimeDecayPhrases('The deadline is October 14, 2026.')).toEqual([]);
    expect(findTimeDecayPhrases('Support ends on 2027-01-12 for Home users.')).toEqual([]);
  });

  it('does NOT flag "today" (deliberate exclusion)', () => {
    expect(findTimeDecayPhrases('Today, the patch is available on all channels.')).toEqual([]);
  });
});

describe('reader-action checks inside checkTechnicalAccuracy', () => {
  it('fails the result when a how-to section has no prerequisites', () => {
    const body = [
      '## Install the update',
      '1. Open Settings.',
      '2. Click Update & Security.',
      '3. Restart your PC.',
    ].join('\n');
    const result = checkTechnicalAccuracy(body);
    expect(result.passed).toBe(false);
    expect(result.missingPrerequisites.length).toBeGreaterThan(0);
  });

  it('fails the result when the body carries time-relative phrases', () => {
    const result = checkTechnicalAccuracy(
      'Microsoft confirmed the rollout last week. The feature is six weeks away.',
    );
    expect(result.passed).toBe(false);
    expect(result.timeDecayHits.length).toBeGreaterThan(0);
  });

  it('renders prerequisite gaps and time-decay hits into the warning', () => {
    const body = [
      '## Install the update',
      '1. Open Settings.',
      '2. Click Update & Security.',
      'The rollout widened earlier this month.',
    ].join('\n');
    const warning = buildTechnicalAccuracyWarning(checkTechnicalAccuracy(body)) ?? '';
    expect(warning).toContain('prerequisites/scope');
    expect(warning).toContain('time-relative');
  });

  it('renders prerequisite gaps and time-decay hits as feedback items without dashes', () => {
    const body = [
      '## Install the update',
      '1. Open Settings.',
      '2. Click Update & Security.',
      'The rollout widened earlier this month.',
    ].join('\n');
    const feedback = buildTechnicalAccuracyFeedback(checkTechnicalAccuracy(body)) ?? '';
    expect(feedback).toContain('never says what it applies to');
    expect(feedback).toContain('earlier this month');
    expect(feedback).not.toContain('—');
    expect(feedback).not.toContain('–');
  });
});

describe('READER_ACTION_GATE_INSTRUCTION', () => {
  it('carries the operator standard verbatim: prerequisites, source support, date scoping, NEEDS EDITOR REVIEW', () => {
    expect(READER_ACTION_GATE_INSTRUCTION).toContain('reader-action verification');
    expect(READER_ACTION_GATE_INSTRUCTION).toContain('eligibility requirements');
    expect(READER_ACTION_GATE_INSTRUCTION).toContain('explicitly supports the claim beside it');
    expect(READER_ACTION_GATE_INSTRUCTION).toContain('NEEDS EDITOR REVIEW');
  });
});
