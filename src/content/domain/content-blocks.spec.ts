import { assertContentContract, blocksToHtml, blocksToMarkdown, markdownToBlocks } from './content-blocks';

describe('markdownToBlocks', () => {
  it('converts the drafting subset into calliope blocks', () => {
    const blocks = markdownToBlocks(
      [
        '## Why it matters',
        '',
        'First line of a paragraph',
        'continues here with a [link](https://example.com).',
        '',
        '- one',
        '- two',
        '',
        '1. first',
        '2. second',
        '',
        '> A quote.',
        '',
        '```ts',
        'const x = 1;',
        '```',
      ].join('\n'),
    );
    expect(blocks).toEqual([
      { type: 'heading', data: { level: 2, text: 'Why it matters' } },
      { type: 'paragraph', data: { text: 'First line of a paragraph continues here with a [link](https://example.com).' } },
      { type: 'list', data: { style: 'bullet', items: ['one', 'two'] } },
      { type: 'list', data: { style: 'ordered', items: ['first', 'second'] } },
      { type: 'quote', data: { text: 'A quote.' } },
      { type: 'code', data: { code: 'const x = 1;', language: 'ts' } },
    ]);
  });

  it('keeps GFM tables as a table block (pipes inside cells escaped)', () => {
    const blocks = markdownToBlocks(['| Plan | Price |', '| --- | ---: |', '| Basic | $5 |', '| A \\| B | $9 |'].join('\n'));
    expect(blocks).toEqual([{ type: 'table', data: { header: ['Plan', 'Price'], rows: [['Basic', '$5'], ['A | B', '$9']] } }]);
  });

  it('refuses a body that converts to nothing, or to more blocks than calliope accepts', () => {
    expect(() => markdownToBlocks('   \n\n  ')).toThrow(/zero content blocks/);
    const tooMany = Array.from({ length: 201 }, (_, i) => `Paragraph ${i}.`).join('\n\n');
    expect(() => markdownToBlocks(tooMany)).toThrow(/at most 200/);
  });
});

describe('blocksToMarkdown / blocksToHtml', () => {
  it('round-trips markdownToBlocks', () => {
    const md = [
      '# Title',
      'Para with **bold**.',
      '- a\n- b',
      '1. x\n2. y',
      '> q',
      '```\ncode\n```',
      '| H1 | H2 |\n| --- | --- |\n| a | b |',
    ].join('\n\n');
    const blocks = markdownToBlocks(md);
    expect(markdownToBlocks(blocksToMarkdown(blocks))).toEqual(blocks);
  });

  it('renders HTML with paragraphs and real anchors (what persona/calibration measure)', () => {
    const html = blocksToHtml([
      { type: 'paragraph', data: { text: 'See [the source](https://example.com/a).' } },
      { type: 'heading', data: { level: 2, text: 'Next' } },
    ]);
    expect(html).toContain('<a href="https://example.com/a">the source</a>');
    expect(html).toMatch(/<p>.*<\/p>/);
    expect(html).toContain('<h2>Next</h2>');
  });

  it('reads the text of an unknown block type and ignores junk instead of inventing prose', () => {
    expect(blocksToMarkdown([{ type: 'callout', data: { text: 'Heads up.' } }, null, 'x', { type: 'embed', data: { url: 'u' } }])).toBe(
      'Heads up.',
    );
    expect(blocksToMarkdown('not an array')).toBe('');
  });
});

describe('assertContentContract', () => {
  it('rejects malformed blocks', () => {
    expect(() => assertContentContract([{ type: '', data: {} }])).toThrow(/block type/);
    expect(() => assertContentContract([{ type: 'p', data: null as never }])).toThrow(/block data/);
  });
});
