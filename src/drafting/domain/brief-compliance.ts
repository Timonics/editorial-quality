/**
 * Deterministic brief-compliance checker.
 *
 * Why this exists (live failures, 2026-10): the assignment briefs that
 * arrive in the topic string carry operator-grade constraints — "Key facts
 * (pre-verified, use these)", "Constraints (must follow)", external-link
 * targets, and "Pre-ship checks: FCxx (…)" annotations. Drafts repeatedly
 * failed them (wrong preload date, missing download-code fact, speculation
 * the brief forbade) and no deterministic layer noticed: the checks are
 * sitting in the brief as plain text. This module parses the checkable
 * parts of the brief and diffs them against the shipped body, entirely in
 * code.
 *
 * What it checks (all deterministic, no LLM):
 *   - KEY FACTS: every date, price, and quoted phrase a fact line carries
 *     must appear in the body. Dates are canonicalized both sides (so
 *     "12 Nov 2026", "Nov 12, 2026" and "November 12, 2026" match); prices
 *     are comma-stripped; quoted phrases compare case-insensitively.
 *   - CONSTRAINTS: a quoted phrase in a "do not / never / no" constraint
 *     must NOT appear in the body; any other quoted phrase in a constraint
 *     MUST appear (e.g. 'State the Game Pass status plainly as "not in
 *     Game Pass at launch"').
 *   - EXTERNAL LINKS: "3-5 authoritative external links" / "at least N
 *     external links" targets are counted against the body's real outbound
 *     links (the site's own domain excluded).
 *   - PRE-SHIP CHECKS: the parenthetical of each FC code (e.g. "FC03 (12
 *     Nov, download code)") contributes its date/price/quoted tokens, same
 *     matching as key facts.
 *   - VETTED LINK SET: every URL the brief itself lists (Source:/Sources:
 *     citations, "External links (exact):" lines) defines the allowed
 *     source-host set; outbound body links to hosts outside the set are
 *     flagged as stray — EXCEPT when the brief invites additional sources
 *     ("Fill the rest…", "each additional source…").
 *
 * The same parsing also FEEDS the prompt, not just the checker:
 * extractBriefUrls → DraftArticleRequest.requiredSources (the REQUIRED
 * SOURCES prompt block, operator-vetted URLs exempt from the retrieval-only
 * link rule) and extractVerifiedFactLines → DraftArticleRequest.verifiedFacts
 * (the PRE-VERIFIED KEY FACTS block). Both pull from "FACT ANCHORS" and
 * "Key facts" brief sections.
 *
 * Deliberately REPORT-ONLY, same burn-in philosophy as consistency-check.ts:
 * real briefs vary in phrasing, and this parser will see brief shapes its
 * regexes don't cover. Until the false-positive rate is measured against
 * real drafts, violations surface as a warning, never a gate.
 *
 * Briefs that carry no recognizable structure yield an empty rule set and
 * stay silent — plain-topic jobs are unaffected.
 */

const MONTHS: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const MAX_FACTS_CHECKED = 10;
const MAX_LISTED = 3;

/** One key fact (or FC parenthetical) reduced to its checkable tokens. */
export interface BriefFactRule {
  /** The fact line as written in the brief (for the warning). */
  readonly source: string;
  /** Canonical date tokens, e.g. "2026-11-12" (with year) or "11-12" (without). */
  readonly dates: readonly string[];
  /** Normalized prices, e.g. "$79.99". */
  readonly prices: readonly string[];
  /** Quoted phrases that must appear (lowercased). */
  readonly phrases: readonly string[];
}

export interface BriefRules {
  readonly facts: readonly BriefFactRule[];
  /** Quoted phrases that MUST appear in the body (lowercased), with the constraint line they came from. */
  readonly requiredPhrases: ReadonlyArray<{ phrase: string; source: string }>;
  /** Quoted phrases that must NOT appear in the body (lowercased). */
  readonly forbiddenPhrases: ReadonlyArray<{ phrase: string; source: string }>;
  /** External-link target, when the brief states one. */
  readonly linkTarget: { min: number; max: number } | null;
  /**
   * Hostnames of the URLs the brief itself lists (Source:/"External links
   * (exact):" lines) — the operator-vetted source set. null when the brief
   * lists no URLs at all (plain-topic jobs must not flag every link).
   */
  readonly allowedLinkHosts: readonly string[] | null;
  /** True when the brief explicitly invites sources beyond its listed set. */
  readonly allowsAdditionalLinks: boolean;
}

export interface BriefComplianceResult {
  readonly factsMissing: ReadonlyArray<{ fact: string; missing: readonly string[] }>;
  readonly requiredPhrasesMissing: readonly string[];
  readonly forbiddenPhrasesPresent: readonly string[];
  readonly linkCount: { expected: string; actual: number } | null;
  /** Outbound body-link URLs whose host is not in the brief's vetted set. */
  readonly strayLinks: readonly string[];
  readonly rulesParsed: number;
  readonly passed: boolean;
}

// ---------------------------------------------------------------------------
// Token extraction
// ---------------------------------------------------------------------------

/**
 * Canonical date tokens: "2026-11-12" when a year is present, "11-12"
 * (month-day) when it is not, so "12 Nov" matches "November 12" in any
 * year. Both brief and body are reduced to the same token space before
 * comparing.
 */
export function extractDateTokens(text: string): string[] {
  const tokens = new Set<string>();
  const monthName = (raw: string): number | null => MONTHS[raw.toLowerCase()] ?? null;
  const push = (month: number, day: number, year: string | undefined): void => {
    const d = `${month}-${day}`;
    tokens.add(year ? `${year}-${d}` : d);
  };

  const dayFirst = /(\d{1,2})(?:st|nd|rd|th)?(?!\d)\s+(?:of\s+)?([A-Za-z]+)\s*,?\s*(\d{4})?(?!\d)/g;
  for (const m of text.matchAll(dayFirst)) {
    const month = monthName(m[2] ?? '');
    if (month) push(month, parseInt(m[1] ?? '0', 10), m[3]);
  }
  // (?!\d) after the day is load-bearing: without it, "Oct 2026" matches
  // day "20" with year "26".
  const monthFirst = /([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?!\d)\s*,?\s*(\d{4})?(?!\d)/g;
  for (const m of text.matchAll(monthFirst)) {
    const month = monthName(m[1] ?? '');
    if (month) push(month, parseInt(m[2] ?? '0', 10), m[3]);
  }
  return [...tokens];
}

/** Normalized prices: currency symbol plus digits, commas stripped. */
export function extractPriceTokens(text: string): string[] {
  const tokens = new Set<string>();
  for (const m of text.matchAll(/[$£]\s?\d[\d,]*(?:\.\d{1,2})?/g)) {
    tokens.add((m[0] ?? '').replace(/[\s,]/g, ''));
  }
  return [...tokens];
}

/** Double-quoted phrases, lowercased, whitespace-collapsed. */
export function extractQuotedPhrases(text: string): string[] {
  const phrases = new Set<string>();
  for (const m of text.matchAll(/"([^"]+)"/g)) {
    const phrase = (m[1] ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
    if (phrase.length > 0) phrases.add(phrase);
  }
  return [...phrases];
}

// ---------------------------------------------------------------------------
// Brief parsing
// ---------------------------------------------------------------------------

const SECTION_STARTERS = [
  'fact anchors',
  'key facts',
  'constraints',
  'format:',
  'external links:',
  'pre-ship checks',
];

/**
 * Splits the brief's bullet lines out of the topic text. Briefs are not
 * perfectly regular, so this is deliberately liberal: a bullet line is any
 * line starting with "- " that appears at or after a recognized section
 * starter and before the closing ``` fence or the next section.
 */
function sectionBullets(topic: string, sectionStarter: string): string[] {
  const lower = topic.toLowerCase();
  const startIdx = lower.indexOf(sectionStarter);
  if (startIdx < 0) return [];
  const after = topic.slice(startIdx);
  const fenceEnd = after.indexOf('```');
  const sectionText = fenceEnd >= 0 ? after.slice(0, fenceEnd) : after;

  const bullets: string[] = [];
  const lines = sectionText.split('\n');
  let inSection = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!inSection) {
      inSection = true; // the starter line itself begins the section
      continue;
    }
    const lowerTrimmed = trimmed.toLowerCase();
    if (SECTION_STARTERS.some((s) => lowerTrimmed.startsWith(s))) break;
    if (trimmed.startsWith('- ')) bullets.push(trimmed.slice(2).trim());
    else if (trimmed === '' || trimmed.startsWith('**')) continue;
    else if (bullets.length > 0) break; // prose after bullets ends the list
  }
  return bullets;
}

/** One bullet line reduced to a fact rule; null when nothing checkable is in it. */
function factRuleFromLine(line: string): BriefFactRule | null {
  const dates = extractDateTokens(line);
  const prices = extractPriceTokens(line);
  const phrases = extractQuotedPhrases(line);
  if (dates.length === 0 && prices.length === 0 && phrases.length === 0) return null;
  return { source: line, dates, prices, phrases };
}

const NEGATION_RE = /\b(do not|don't|never|no |must not|avoid)\b/i;

const ADDITIONAL_SOURCES_RE = /\b(fill the rest|each additional|additional sources?|plus one|other confirmed|rest of the)\b/i;

const MAX_VERIFIED_FACT_LINES = 20;

/**
 * Every http(s) URL the brief text carries (Source: citations, "External
 * links (exact):" lines, inline mentions), trailing sentence punctuation
 * stripped, de-duplicated, order-preserved. Feeds the prompt's REQUIRED
 * SOURCES block via DraftArticleRequest.requiredSources.
 */
export function extractBriefUrls(topic: string): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const m of topic.matchAll(/https?:\/\/[^\s)]+/g)) {
    const url = (m[0] ?? '').replace(/[.,;)·]+$/g, '');
    if (url.length === 0 || seen.has(url)) continue;
    seen.add(url);
    urls.push(url);
  }
  return urls;
}

/**
 * Fact-anchor / key-fact bullet lines, with inline `Source: …` / `Sources: …`
 * citations stripped, limited to lines that actually carry a checkable token
 * (a date, a price, or a quoted phrase — the same extractors factRuleFromLine
 * uses). Caps at 20 lines. Feeds the prompt's PRE-VERIFIED KEY FACTS block
 * via DraftArticleRequest.verifiedFacts.
 */
export function extractVerifiedFactLines(topic: string): string[] {
  const lines: string[] = [];
  for (const sectionStarter of ['fact anchors', 'key facts']) {
    for (const bullet of sectionBullets(topic, sectionStarter)) {
      const line = bullet.replace(/\s+sources?:.*$/i, '').trim();
      if (line.length === 0 || !factRuleFromLine(line)) continue;
      lines.push(line);
      if (lines.length >= MAX_VERIFIED_FACT_LINES) return lines;
    }
  }
  return lines;
}

/** Parses the checkable rules out of a brief-carrying topic string. */
export function parseBriefRules(topic: string): BriefRules {
  const facts: BriefFactRule[] = [];
  for (const line of sectionBullets(topic, 'key facts').slice(0, MAX_FACTS_CHECKED)) {
    const rule = factRuleFromLine(line);
    if (rule) facts.push(rule);
  }

  const requiredPhrases: Array<{ phrase: string; source: string }> = [];
  const forbiddenPhrases: Array<{ phrase: string; source: string }> = [];
  for (const line of sectionBullets(topic, 'constraints')) {
    for (const m of line.matchAll(/"([^"]+)"/g)) {
      const phrase = (m[1] ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
      if (phrase.length === 0) continue;
      // A quote preceded by a negation cue is forbidden content ("do not
      // write 'X'"); a quote the sentence instructs the writer to state is
      // required wording ("state the status plainly as 'X' — do not
      // speculate"). The cue's position relative to the quote decides.
      if (NEGATION_RE.test(line.slice(0, m.index))) forbiddenPhrases.push({ phrase, source: line });
      else requiredPhrases.push({ phrase, source: line });
    }
  }

  // Format lines can name required sections in quotes.
  const formatIdx = topic.toLowerCase().indexOf('format:');
  if (formatIdx >= 0) {
    const formatLine = topic.slice(formatIdx).split('\n')[0] ?? '';
    for (const phrase of extractQuotedPhrases(formatLine)) {
      requiredPhrases.push({ phrase, source: formatLine.trim() });
    }
  }

  // External-link targets: "3-5 authoritative external links" / "at least N external links".
  let linkTarget: { min: number; max: number } | null = null;
  const range = /(\d+)\s*[-–]\s*(\d+)\s+authoritative external links?/i.exec(topic);
  const WORD_NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
  const atLeast = /at least (\d+|one|two|three|four|five)\s+external links?/i.exec(topic);
  if (range) linkTarget = { min: parseInt(range[1] ?? '0', 10), max: parseInt(range[2] ?? '0', 10) };
  else if (atLeast) {
    const raw = atLeast[1] ?? '1';
    const min = /^\d+$/.test(raw) ? parseInt(raw, 10) : (WORD_NUMBERS[raw.toLowerCase()] ?? 1);
    linkTarget = { min, max: Number.MAX_SAFE_INTEGER };
  }

  // Pre-ship FC annotations: the parenthetical carries the checkable tokens.
  for (const m of topic.matchAll(/FC\d+\s*\(([^)]+)\)/g)) {
    const rule = factRuleFromLine(m[1] ?? '');
    if (rule) facts.push({ ...rule, source: `pre-ship check (${m[1]?.trim()})` });
  }

  // Vetted link set: the URLs the brief itself lists define the allowed
  // source hosts; null when the brief lists none (plain-topic jobs stay
  // silent). A brief that invites sources beyond its list ("Fill the rest…")
  // never flags strays.
  const briefUrls = extractBriefUrls(topic);
  const allowedLinkHosts: readonly string[] | null =
    briefUrls.length === 0
      ? null
      : [
          ...new Set(
            briefUrls
              .map((u) => {
                try {
                  return new URL(u).hostname;
                } catch {
                  return null;
                }
              })
              .filter((h): h is string => h !== null && h.length > 0),
          ),
        ];
  const allowsAdditionalLinks = ADDITIONAL_SOURCES_RE.test(topic);

  return { facts, requiredPhrases, forbiddenPhrases, linkTarget, allowedLinkHosts, allowsAdditionalLinks };
}

// ---------------------------------------------------------------------------
// Body checking
// ---------------------------------------------------------------------------

/** Outbound http(s) markdown links in the body, excluding the site's own domain. */
export function countExternalLinks(body: string, site: string): number {
  let count = 0;
  for (const m of body.matchAll(/\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/g)) {
    const url = m[1] ?? '';
    let host: string | null;
    try {
      host = new URL(url).hostname;
    } catch {
      host = null;
    }
    if (host && (host === site || host.endsWith(`.${site}`))) continue;
    count++;
  }
  return count;
}

/**
 * Diffs the shipped body against the parsed rules. Every comparison runs
 * in canonical token space (dates) or normalized substring space (prices,
 * phrases), both case-insensitive.
 */
export function checkBriefCompliance(body: string, rules: BriefRules, site: string): BriefComplianceResult {
  const bodyLower = body.toLowerCase();
  const bodyPrices = new Set(extractPriceTokens(body));
  const bodyDates = new Set<string>();
  // Both full (year) and bare (month-day) forms count: a brief fact with a
  // year also matches a body date that omits it, and vice versa.
  for (const token of extractDateTokens(body)) {
    bodyDates.add(token);
    const bare = token.replace(/^\d{4}-/, '');
    bodyDates.add(bare);
  }

  const factsMissing: Array<{ fact: string; missing: string[] }> = [];
  for (const fact of rules.facts) {
    const missing: string[] = [];
    for (const date of fact.dates) {
      if (!bodyDates.has(date)) missing.push(date);
    }
    for (const price of fact.prices) {
      if (!bodyPrices.has(price) && !bodyLower.includes(price.toLowerCase())) missing.push(price);
    }
    for (const phrase of fact.phrases) {
      if (!bodyLower.includes(phrase)) missing.push(`"${phrase}"`);
    }
    if (missing.length > 0) factsMissing.push({ fact: fact.source, missing });
  }

  const requiredPhrasesMissing = rules.requiredPhrases
    .filter((r) => !bodyLower.includes(r.phrase))
    .map((r) => r.phrase);
  const forbiddenPhrasesPresent = rules.forbiddenPhrases
    .filter((r) => bodyLower.includes(r.phrase))
    .map((r) => r.phrase);

  let linkCount: { expected: string; actual: number } | null = null;
  if (rules.linkTarget) {
    const actual = countExternalLinks(body, site);
    const { min, max } = rules.linkTarget;
    if (actual < min || actual > max) {
      linkCount = {
        expected: max === Number.MAX_SAFE_INTEGER ? `at least ${min}` : `${min}-${max}`,
        actual,
      };
    }
  }

  // Stray links: when the brief lists a vetted source set, outbound body
  // links to hosts outside it are flagged — same markdown-link regex and
  // site-domain exclusion as countExternalLinks. Briefs that explicitly
  // invite additional sources ("Fill the rest…") opt out entirely.
  const strayLinks: string[] = [];
  if (rules.allowedLinkHosts !== null && !rules.allowsAdditionalLinks) {
    const allowed = new Set(rules.allowedLinkHosts);
    for (const m of body.matchAll(/\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/g)) {
      const url = m[1] ?? '';
      let host: string | null;
      try {
        host = new URL(url).hostname;
      } catch {
        host = null;
      }
      if (!host || host === site || host.endsWith(`.${site}`)) continue;
      if (!allowed.has(host)) strayLinks.push(url);
    }
  }

  const rulesParsed =
    rules.facts.length +
    rules.requiredPhrases.length +
    rules.forbiddenPhrases.length +
    (rules.linkTarget ? 1 : 0) +
    (rules.allowedLinkHosts !== null ? 1 : 0);

  return {
    factsMissing,
    requiredPhrasesMissing,
    forbiddenPhrasesPresent,
    linkCount,
    strayLinks,
    rulesParsed,
    passed:
      factsMissing.length === 0 &&
      requiredPhrasesMissing.length === 0 &&
      forbiddenPhrasesPresent.length === 0 &&
      linkCount === null &&
      strayLinks.length === 0,
  };
}

/** Renders the report-only warning, or null when compliant (or nothing was parsed). */
export function buildBriefComplianceWarning(result: BriefComplianceResult): string | null {
  if (result.rulesParsed === 0 || result.passed) return null;
  const parts: string[] = [];
  if (result.factsMissing.length > 0) {
    const shown = result.factsMissing
      .slice(0, MAX_LISTED)
      .map((f) => `"${f.fact.slice(0, 80)}" missing ${f.missing.join(', ')}`)
      .join('; ');
    const more = result.factsMissing.length > MAX_LISTED ? ` (+${result.factsMissing.length - MAX_LISTED} more)` : '';
    parts.push(`${result.factsMissing.length} brief key fact(s) not reflected in the draft: ${shown}${more}`);
  }
  if (result.requiredPhrasesMissing.length > 0) {
    parts.push(
      `required wording from the brief absent: ${result.requiredPhrasesMissing
        .slice(0, MAX_LISTED)
        .map((p) => `"${p}"`)
        .join(', ')}`,
    );
  }
  if (result.forbiddenPhrasesPresent.length > 0) {
    parts.push(
      `brief-forbidden wording present: ${result.forbiddenPhrasesPresent
        .slice(0, MAX_LISTED)
        .map((p) => `"${p}"`)
        .join(', ')}`,
    );
  }
  if (result.linkCount) {
    parts.push(
      `external link count ${result.linkCount.actual} outside the brief's target of ${result.linkCount.expected}`,
    );
  }
  if (result.strayLinks.length > 0) {
    const shown = result.strayLinks.slice(0, MAX_LISTED).join(', ');
    const more = result.strayLinks.length > MAX_LISTED ? ` (+${result.strayLinks.length - MAX_LISTED} more)` : '';
    parts.push(`link(s) to sources not in the brief's vetted list: ${shown}${more}`);
  }
  return `Brief compliance (deterministic, report-only): ${parts.join('; ')}.`;
}
