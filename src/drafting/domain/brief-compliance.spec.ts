/**
 * Specs for the deterministic brief-compliance checker: rule parsing from
 * real brief shapes, canonical date/price/phrase matching, external-link
 * counting, and the report-only warning renderer.
 */
import {
  buildBriefComplianceWarning,
  checkBriefCompliance,
  countExternalLinks,
  extractBriefUrls,
  extractDateTokens,
  extractPriceTokens,
  extractQuotedPhrases,
  extractVerifiedFactLines,
  parseBriefRules,
} from './brief-compliance';

// A real-shaped brief (condensed from the live MW4 topic, 2026-10).
const MW4_BRIEF = [
  'Call of Duty: Modern Warfare 4 release date, early access and Game Pass status Market: US first.',
  'Key facts (pre-verified, use these):',
  '- Launches 23 Oct 2026 on PS5, Xbox Series X|S, PC and Switch 2.',
  '- Campaign early access from 16 Oct 2026 for digital pre-orders.',
  '- NOT in Game Pass at launch.',
  'Constraints (must follow):',
  '- State the Game Pass status plainly as "not in Game Pass at launch" — do not speculate about future Game Pass arrival.',
  '- Attribute early-access terms to Activision\'s official support page.',
  'Format: Explainer — release date section, early access section, Game Pass section.',
  'External links: Activision support page and the Xbox store page inline. Aim for 3-5 authoritative external links.',
  '```',
  '**Pre-ship checks:** FC20 (all three facts exact) ✔ · no Game Pass speculation ✔',
].join('\n');

describe('token extraction', () => {
  it('canonicalizes date formats both directions', () => {
    expect(extractDateTokens('Launches 23 Oct 2026 on PS5')).toEqual(['2026-10-23']);
    expect(extractDateTokens('launches October 23, 2026')).toEqual(['2026-10-23']);
    expect(extractDateTokens('from 16 Oct 2026')).toEqual(['2026-10-16']);
    // Bare month-day when no year is present.
    expect(extractDateTokens('before November 20')).toEqual(['11-20']);
  });

  it('extracts and normalizes prices', () => {
    expect(extractPriceTokens('costs $79.99 in the US and £69.99 in the UK')).toEqual(['$79.99', '£69.99']);
    expect(extractPriceTokens('at $1,299.00')).toEqual(['$1299.00']);
  });

  it('extracts quoted phrases lowercased with collapsed whitespace', () => {
    expect(extractQuotedPhrases('state it plainly as "Not In Game Pass At Launch" now')).toEqual([
      'not in game pass at launch',
    ]);
  });
});

describe('parseBriefRules', () => {
  it('parses key facts, constraints, link targets, and FC parentheticals from a real brief', () => {
    const rules = parseBriefRules(MW4_BRIEF);
    // The two date-carrying key facts become rules; "NOT in Game Pass at
    // launch." carries no date/price/quote and is not checkable.
    expect(rules.facts).toHaveLength(2);
    expect(rules.facts.some((f) => f.dates.includes('2026-10-23'))).toBe(true);
    expect(rules.facts.some((f) => f.dates.includes('2026-10-16'))).toBe(true);
    // 'State the status plainly as "X" — do not speculate': the quote is
    // REQUIRED wording (the negation follows it); nothing is forbidden.
    expect(rules.requiredPhrases.map((r) => r.phrase)).toContain('not in game pass at launch');
    expect(rules.forbiddenPhrases).toEqual([]);
    // 3-5 authoritative external links.
    expect(rules.linkTarget).toEqual({ min: 3, max: 5 });
  });

  it('parses "at least N external links" as an open range', () => {
    const rules = parseBriefRules('Some topic.\nExternal links: aim for at least one external link per anchor entry.\n```');
    expect(rules.linkTarget).toEqual({ min: 1, max: Number.MAX_SAFE_INTEGER });
  });

  it('returns an empty rule set for plain topics with no brief structure', () => {
    const rules = parseBriefRules('rate decision market reaction');
    expect(rules.facts).toEqual([]);
    expect(rules.requiredPhrases).toEqual([]);
    expect(rules.forbiddenPhrases).toEqual([]);
    expect(rules.linkTarget).toBeNull();
  });
});

describe('countExternalLinks', () => {
  it('counts outbound markdown links and excludes the site\'s own domain', () => {
    const body =
      'See [Activision](https://support.activision.com/mw4) and [Xbox](https://www.xbox.com/games/mw4) ' +
      'and [our own coverage](https://headlinebulletin.com/more) for context.';
    expect(countExternalLinks(body, 'headlinebulletin.com')).toBe(2);
  });
});

describe('checkBriefCompliance', () => {
  const rules = parseBriefRules(MW4_BRIEF);

  it('passes a body that reflects every brief fact and constraint', () => {
    const body =
      'Modern Warfare 4 launches on October 23, 2026. ' +
      'Campaign early access opens 16 Oct 2026 for digital pre-orders. ' +
      'The game is not in Game Pass at launch, full stop. ' +
      'See [the support page](https://support.activision.com/mw4), ' +
      '[the Xbox page](https://www.xbox.com/games/mw4), and ' +
      '[the Nintendo post](https://www.nintendo.com/news) for the sources.';
    const result = checkBriefCompliance(body, rules, 'headlinebulletin.com');
    expect(result.passed).toBe(true);
    expect(buildBriefComplianceWarning(result)).toBeNull();
  });

  it('flags a body that dropped a key-fact date and used a wrong one', () => {
    const body =
      'Modern Warfare 4 launches on October 24, 2026. ' + // wrong day: brief says 23
      'Campaign early access opens 16 Oct 2026 for digital pre-orders. ' +
      'The game is not in Game Pass at launch. ' +
      'See [a](https://support.activision.com/mw4), [b](https://www.xbox.com/games/mw4), ' +
      'and [c](https://www.nintendo.com/news).';
    const result = checkBriefCompliance(body, rules, 'headlinebulletin.com');
    expect(result.passed).toBe(false);
    expect(result.factsMissing.length).toBeGreaterThan(0);
    const warning = buildBriefComplianceWarning(result) ?? '';
    expect(warning).toContain('Brief compliance');
    expect(warning).toContain('2026-10-23');
  });

  it('flags forbidden wording when the brief negates a quoted phrase', () => {
    const brief = 'Topic.\nConstraints (must follow):\n- Do not write "coming to Game Pass in 2027".\n```';
    const rules = parseBriefRules(brief);
    expect(rules.forbiddenPhrases.map((f) => f.phrase)).toContain('coming to game pass in 2027');
    const hit = checkBriefCompliance('Speculation says coming to Game Pass in 2027 regardless.', rules, 'pilot.example');
    expect(hit.forbiddenPhrasesPresent).toContain('coming to game pass in 2027');
    expect(buildBriefComplianceWarning(hit) ?? '').toContain('brief-forbidden');
    const clean = checkBriefCompliance('No speculation appears here at all.', rules, 'pilot.example');
    expect(clean.forbiddenPhrasesPresent).toEqual([]);
  });

  it('flags missing required wording and out-of-range link counts', () => {
    const body =
      'Modern Warfare 4 launches on October 23, 2026. ' +
      'Campaign early access opens 16 Oct 2026. ' +
      'The game skips Game Pass entirely. ' + // does not carry the required plain phrasing
      'See [a](https://support.activision.com/mw4).'; // 1 link, brief wants 3-5
    const result = checkBriefCompliance(body, rules, 'headlinebulletin.com');
    expect(result.requiredPhrasesMissing).toContain('not in game pass at launch');
    expect(result.linkCount).toEqual({ expected: '3-5', actual: 1 });
  });

  it('matches FC parenthetical tokens against the body', () => {
    const brief =
      'Topic here.\n**Pre-ship checks:** FC03 (12 Nov, download code) ✔ · FC30 ✔\n```';
    const rules = parseBriefRules(brief);
    expect(rules.facts.some((f) => f.source.includes('12 Nov'))).toBe(true);

    const missing = checkBriefCompliance('Nothing about dates here.', rules, 'pilot.example');
    expect(missing.passed).toBe(false);

    const present = checkBriefCompliance(
      'Pre-load opens on 12 Nov 2026. The box holds a download code, not a disc.',
      rules,
      'pilot.example',
    );
    expect(present.factsMissing).toEqual([]);
  });

  it('stays silent on a zero-rule parse', () => {
    const result = checkBriefCompliance('anything at all', parseBriefRules('plain topic'), 'pilot.example');
    expect(result.rulesParsed).toBe(0);
    expect(buildBriefComplianceWarning(result)).toBeNull();
  });
});

describe('extractBriefUrls', () => {
  it('collects every URL, strips trailing punctuation, and dedupes order-preserved', () => {
    const brief =
      'Topic.\n' +
      'FACT ANCHORS (verified against the store listing):\n' +
      '- VERIFIED — Launches 23 Oct 2026. Source: https://support.activision.com/mw4.\n' +
      '- Also confirmed at (https://support.activision.com/mw4) and https://store.example.com/page; noted.\n' +
      'External links (exact): https://www.xbox.com/games/mw4 · https://www.nintendo.com/news,\n' +
      '```';
    expect(extractBriefUrls(brief)).toEqual([
      'https://support.activision.com/mw4',
      'https://store.example.com/page',
      'https://www.xbox.com/games/mw4',
      'https://www.nintendo.com/news',
    ]);
  });

  it('returns an empty array for plain topics with no URLs', () => {
    expect(extractBriefUrls('rate decision market reaction')).toEqual([]);
  });
});

describe('extractVerifiedFactLines', () => {
  // A FACT ANCHORS brief in the current shape (uppercase heading, VERIFIED
  // labels, inline Source: citations) plus a legacy "Key facts" section.
  const ANCHOR_BRIEF = [
    'GTA 6 PC preload timing for Steam Deck verification.',
    'FACT ANCHORS (verified against the Steam listing and Rockstar support):',
    '- VERIFIED — Pre-load opens 14 Nov 2026 at 09:00 PT. Source: https://store.example.com/gta6',
    '- VERIFIED — The edition costs $69.99 at launch. Sources: https://a.example/pricing, https://b.example/pricing',
    '- VERIFIED — The rollout uses "staggered global unlock" timing. Source: https://a.example/unlock',
    '- Background colour note with no checkable token.',
    'Key facts (pre-verified, use these):',
    '- Launches 19 Nov 2026 on PC.',
    '```',
  ].join('\n');

  it('keeps labels, strips Source:/Sources: citations, and drops non-fact bullets from both sections', () => {
    expect(extractVerifiedFactLines(ANCHOR_BRIEF)).toEqual([
      'VERIFIED — Pre-load opens 14 Nov 2026 at 09:00 PT.',
      'VERIFIED — The edition costs $69.99 at launch.',
      'VERIFIED — The rollout uses "staggered global unlock" timing.',
      'Launches 19 Nov 2026 on PC.',
    ]);
  });

  it('returns an empty array when the brief has no fact sections', () => {
    expect(extractVerifiedFactLines('plain topic')).toEqual([]);
  });
});

describe('vetted link set (stray links)', () => {
  const BRIEF_WITH_SOURCES =
    'Topic.\n' +
    'FACT ANCHORS (verified against the publisher):\n' +
    '- VERIFIED — Launches 23 Oct 2026. Source: https://support.activision.com/mw4\n' +
    'External links (exact): https://www.xbox.com/games/mw4\n' +
    '```';

  it('parses the vetted host set from the brief URLs, or null when it lists none', () => {
    const rules = parseBriefRules(BRIEF_WITH_SOURCES);
    expect(rules.allowedLinkHosts).toEqual(['support.activision.com', 'www.xbox.com']);
    expect(rules.allowsAdditionalLinks).toBe(false);
    // The MW4 brief names pages but lists no URLs: no vetted set, no stray check.
    expect(parseBriefRules(MW4_BRIEF).allowedLinkHosts).toBeNull();
  });

  it('flags body links to hosts outside the vetted set and fails the check', () => {
    const rules = parseBriefRules(BRIEF_WITH_SOURCES);
    const body =
      'Launches 23 Oct 2026. See [support](https://support.activision.com/mw4) ' +
      'and [a stray tracker](https://seo-farm.example/post) and [another](https://www.nintendo.com/news).';
    const result = checkBriefCompliance(body, rules, 'headlinebulletin.com');
    expect(result.strayLinks).toEqual(['https://seo-farm.example/post', 'https://www.nintendo.com/news']);
    expect(result.passed).toBe(false);
    const warning = buildBriefComplianceWarning(result) ?? '';
    expect(warning).toContain("not in the brief's vetted list");
    expect(warning).toContain('https://seo-farm.example/post');
  });

  it('does not flag links within the vetted set (and passes when nothing else is missing)', () => {
    const rules = parseBriefRules(BRIEF_WITH_SOURCES);
    const body =
      'Launches 23 Oct 2026. See [support](https://support.activision.com/mw4) and [xbox](https://www.xbox.com/games/mw4).';
    const result = checkBriefCompliance(body, rules, 'headlinebulletin.com');
    expect(result.strayLinks).toEqual([]);
    expect(result.passed).toBe(true);
    expect(buildBriefComplianceWarning(result)).toBeNull();
  });

  it('does not flag stray links when the brief invites additional sources', () => {
    const brief =
      'Topic.\n' +
      'External links (exact): https://www.xbox.com/games/mw4\n' +
      'Fill the rest with each additional source you confirm via search.\n' +
      '```';
    const rules = parseBriefRules(brief);
    expect(rules.allowsAdditionalLinks).toBe(true);
    const body = 'See [xbox](https://www.xbox.com/games/mw4) and [extra](https://extra.example/story).';
    const result = checkBriefCompliance(body, rules, 'headlinebulletin.com');
    expect(result.strayLinks).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it('ignores the site\'s own domain in the stray-link scan, like the link counter', () => {
    const rules = parseBriefRules(BRIEF_WITH_SOURCES);
    const body =
      'Launches 23 Oct 2026. See [ourselves](https://headlinebulletin.com/related) ' +
      'and [support](https://support.activision.com/mw4).';
    const result = checkBriefCompliance(body, rules, 'headlinebulletin.com');
    expect(result.strayLinks).toEqual([]);
    expect(result.passed).toBe(true);
  });
});
