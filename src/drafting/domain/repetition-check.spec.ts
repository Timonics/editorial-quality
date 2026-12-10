import { buildRepetitionWarning, checkRepetition } from './repetition-check';

describe('checkRepetition', () => {
  it('passes clean prose with no repeats', () => {
    const body =
      'The store listing shows a midnight unlock on the East Coast. West Coast players get the game earlier ' +
      'in the evening. Rockstar has stayed silent on the exact hour.';
    const result = checkRepetition(body);
    expect(result.passed).toBe(true);
    expect(result.repeatedPhrases).toEqual([]);
    expect(result.overusedLinks).toEqual([]);
  });

  it('flags an 8-word shingle repeated 3+ times with content words — the repeated-hedging tell', () => {
    const hedge = 'Rockstar has not confirmed an official unlock time for the game';
    const body = [
      `${hedge}, and the listing says little.`,
      'The table above gives the store-derived hours.',
      `${hedge}, so treat them as provisional.`,
      'Sony has shifted timestamps before.',
      `${hedge}, which is the honest state of play.`,
    ].join('\n\n');
    const result = checkRepetition(body);
    expect(result.passed).toBe(false);
    // The flagged unit is an 8-word shingle inside the hedge, not the whole sentence.
    expect(
      result.repeatedPhrases.some((p) => p.includes('rockstar') && p.includes('unlock')),
    ).toBe(true);
  });

  it('does NOT flag shingles made only of function words', () => {
    // "is not in the" recurs but is pure filler scaffolding — no signal.
    const body =
      'The unlock is not in the listing. The price is not in the announcement. ' +
      'The time is not in the newswire post either, at least so far today.';
    const result = checkRepetition(body);
    expect(result.repeatedPhrases).toEqual([]);
  });

  it('flags a link cited 4+ times (link stuffing)', () => {
    const link = 'https://www.gtavice.net/news/gta-6-playstation-worldwide-release-countdown';
    const body = Array.from({ length: 4 }, (_, i) => `[passage ${i}](${link})`).join(' ');
    const result = checkRepetition(body);
    expect(result.passed).toBe(false);
    expect(result.overusedLinks).toEqual([{ url: link, count: 4 }]);
  });

  it('accepts a link cited 3 times (legitimate re-reference)', () => {
    const link = 'https://example.com/source';
    const body = Array.from({ length: 3 }, (_, i) => `[ref ${i}](${link})`).join(' ');
    expect(checkRepetition(body).passed).toBe(true);
  });

  it('caps reported items at 5 per category', () => {
    const links = Array.from({ length: 8 }, (_, i) => `https://example.com/${i}`);
    const body = links.map((u) => `[x](${u}) [y](${u}) [z](${u}) [w](${u})`).join(' ');
    const result = checkRepetition(body);
    expect(result.overusedLinks).toHaveLength(5);
  });

  it('orders repeated phrases by worst offender (count desc), not by first appearance', () => {
    // The filler sentence makes "filler padding text to reach the minimum"
    // appear FIRST in the body, but it repeats only 3x; the hedge repeats 4x
    // and must be reported first regardless of where it first occurs.
    const hedge = 'Rockstar has not confirmed an official unlock time for the game';
    const body = [
      'Filler padding text to reach the minimum word count threshold here.',
      `${hedge}, and the listing says little.`,
      'Filler padding text to reach the minimum word count threshold here.',
      `${hedge}, so treat them as provisional.`,
      'Filler padding text to reach the minimum word count threshold here.',
      `${hedge}, which is the honest state of play.`,
      `${hedge}, full stop.`,
    ].join('\n\n');
    const result = checkRepetition(body);
    expect(result.passed).toBe(false);
    expect(result.repeatedPhrases[0]).toContain('rockstar');
    expect(result.repeatedPhrases[0]).toContain('unlock');
  });

  it('breaks equal-count ties by first appearance, so ordering is deterministic', () => {
    // Each 8-word phrase repeats 3x. Unique separator words between
    // occurrences stop cross-boundary shingles from also qualifying, so the
    // only flagged shingles are the two phrases themselves — and equal counts
    // must fall back to first-appearance order, not hash/iteration luck.
    const a = 'alpha bravo charlie delta echo foxtrot golf hotel';
    const b = 'india juliett kilo lima mike november oscar papa';
    const sep = (n: number) => Array.from({ length: 10 }, (_, i) => `sep${n}word${i}`).join(' ');
    const body = [a, sep(1), a, sep(2), a, b, sep(3), b, sep(4), b].join(' ');
    const result = checkRepetition(body);
    expect(result.repeatedPhrases).toEqual([a, b]);
  });

  it('orders overused links by citation count descending', () => {
    const worst = 'https://example.com/stuffed';
    const mild = 'https://example.com/okay';
    const body =
      Array.from({ length: 6 }, (_, i) => `[a${i}](${worst})`).join(' ') +
      ' ' +
      Array.from({ length: 4 }, (_, i) => `[b${i}](${mild})`).join(' ');
    const result = checkRepetition(body);
    expect(result.overusedLinks).toEqual([
      { url: worst, count: 6 },
      { url: mild, count: 4 },
    ]);
  });

  it('extracts inline hrefs with balanced parentheses whole — Wikipedia-style URLs', () => {
    // The old destination regex stopped at the first ")", truncating
    // /wiki/GTA_VI_(video_game) to /wiki/GTA_VI_ and splitting one
    // citation into two bogus keys.
    const link = 'https://en.wikipedia.org/wiki/GTA_VI_(video_game)';
    const body = Array.from({ length: 4 }, (_, i) => `[passage ${i}](${link})`).join(' ');
    const result = checkRepetition(body);
    expect(result.overusedLinks).toEqual([{ url: link, count: 4 }]);
  });

  it('does not let trailing sentence punctuation split one citation into two links', () => {
    // "[x](https://example.com/page.)" at the end of a sentence captured the
    // period into the URL, so it counted separately from the bare href.
    const link = 'https://example.com/page';
    const body = [
      `[first](${link}.)`,
      `[second](${link})`,
      `[third](${link},)`,
      `[fourth](${link})`,
    ].join(' ');
    const result = checkRepetition(body);
    expect(result.overusedLinks).toEqual([{ url: link, count: 4 }]);
  });

  it('counts bare URLs and autolinks as citations, not just inline links', () => {
    // A draft can stuff the same source without markdown link syntax at all;
    // the stuffing tell is about the URL, not the surface form.
    const bare = 'https://example.com/bare-source';
    const auto = 'https://example.com/autolink-source';
    const body =
      Array.from({ length: 4 }, () => `See ${bare} for the listing.`).join(' ') +
      ' ' +
      Array.from({ length: 4 }, () => `<${auto}>`).join(' ');
    const result = checkRepetition(body);
    expect(result.overusedLinks).toEqual([
      { url: bare, count: 4 },
      { url: auto, count: 4 },
    ]);
  });

  it('counts one URL across mixed surface forms without double-counting inline hrefs', () => {
    // The inline link's href must not ALSO match the bare-URL pass once the
    // markdown span is masked out — 2 inline + 2 bare mentions is 4, not 6.
    const link = 'https://example.com/mixed';
    const body = [
      `[inline one](${link}) and ${link} in prose.`,
      `[inline two](${link}) and ${link} again.`,
    ].join(' ');
    const result = checkRepetition(body);
    expect(result.overusedLinks).toEqual([{ url: link, count: 4 }]);
  });

  it('normalizes case, fragments, and trailing slashes into one bucket', () => {
    // "https://Example.com/Report#section" and "https://example.com/report/"
    // are the same citation in different surface clothes.
    const variants = [
      'https://Example.com/Report#section',
      'https://example.com/report/',
      'https://example.com/Report',
      'https://example.com/report#other',
    ];
    const body = variants.map((u, i) => `[ref ${i}](${u})`).join(' ');
    const result = checkRepetition(body);
    expect(result.overusedLinks).toHaveLength(1);
    expect(result.overusedLinks[0].count).toBe(4);
  });
});

describe('buildRepetitionWarning', () => {
  it('returns null when the check passes', () => {
    expect(buildRepetitionWarning(checkRepetition('all clean prose here, nothing repeats at all'))).toBeNull();
  });

  it('renders both categories in one report-only warning', () => {
    const link = 'https://example.com/a';
    const hedge = 'Rockstar has not confirmed an official unlock time for the game';
    const body =
      Array.from({ length: 4 }, (_, i) => `[r${i}](${link})`).join(' ') +
      ' ' +
      Array.from({ length: 3 }, () => `${hedge}.`).join(' ');
    const warning = buildRepetitionWarning(checkRepetition(body))!;
    expect(warning).toContain('Repetition check (deterministic, report-only)');
    expect(warning).toContain('link stuffing');
    expect(warning).toContain('hedging/padding');
    expect(warning).toContain(`${link} (x4)`);
  });
});
