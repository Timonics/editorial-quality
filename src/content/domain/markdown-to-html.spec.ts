import { markdownToHtml } from './markdown-to-html';

describe('markdownToHtml', () => {
  it('wraps a plain paragraph in <p>', () => {
    expect(markdownToHtml('Just a sentence.')).toBe('<p>Just a sentence.</p>');
  });

  it('splits blank-line-separated blocks into separate paragraphs', () => {
    const html = markdownToHtml('First paragraph.\n\nSecond paragraph.');
    expect(html).toBe('<p>First paragraph.</p>\n<p>Second paragraph.</p>');
  });

  it('joins soft-wrapped lines within one paragraph with a space, not a break', () => {
    const html = markdownToHtml('Line one\nline two continues the same paragraph.');
    expect(html).toBe('<p>Line one line two continues the same paragraph.</p>');
  });

  it('converts headings 1-6', () => {
    expect(markdownToHtml('# Title')).toBe('<h1>Title</h1>');
    expect(markdownToHtml('### Subheading')).toBe('<h3>Subheading</h3>');
  });

  it('converts bold, italic, and bold+italic', () => {
    expect(markdownToHtml('**bold**')).toBe('<p><strong>bold</strong></p>');
    expect(markdownToHtml('*italic*')).toBe('<p><em>italic</em></p>');
    expect(markdownToHtml('***both***')).toBe('<p><strong><em>both</em></strong></p>');
  });

  it('converts inline code', () => {
    expect(markdownToHtml('Use `npm install`.')).toBe('<p>Use <code>npm install</code>.</p>');
  });

  it('converts a bullet list into <ul><li>', () => {
    const html = markdownToHtml('- first\n- second\n- third');
    expect(html).toBe('<ul><li>first</li><li>second</li><li>third</li></ul>');
  });

  it('converts a numbered list into <ol><li>', () => {
    const html = markdownToHtml('1. first\n2. second');
    expect(html).toBe('<ol><li>first</li><li>second</li></ol>');
  });

  it('converts a blockquote', () => {
    expect(markdownToHtml('> quoted text')).toBe('<blockquote><p>quoted text</p></blockquote>');
  });

  it('converts a horizontal rule', () => {
    expect(markdownToHtml('---')).toBe('<hr>');
  });

  it('converts a markdown link', () => {
    expect(markdownToHtml('[VT](https://pilot.example)')).toBe('<p><a href="https://pilot.example">VT</a></p>');
  });

  it('escapes literal HTML-significant characters in the source prose so they cannot be mistaken for real tags', () => {
    const html = markdownToHtml('5 < 10 & 10 > 5');
    expect(html).toBe('<p>5 &lt; 10 &amp; 10 &gt; 5</p>');
  });

  it('escapes a literal quote in a link URL so it cannot break out of the href attribute (Sentinel review, WARN)', () => {
    // Without attribute-escaping, this would close href early and inject
    // a new attribute: <a href="x" onmouseover="evil">text</a>. No
    // parens in the payload — the link regex's own simplistic
    // (non-nesting-aware) paren matching is a separate, pre-existing,
    // documented limitation, not what this test is checking.
    const html = markdownToHtml('[text](x" onmouseover="evil)');
    expect(html).toBe('<p><a href="x&quot; onmouseover=&quot;evil">text</a></p>');
    expect(html).not.toContain('onmouseover="evil');
  });

  it('strips markdown image syntax entirely rather than mis-rendering it as "!<link>" (real bug found 2026-08-21)', () => {
    // Before the fix, the link regex's [text](url) pattern also matched the [alt](url) half
    // of ![alt](url), producing a literal "!" followed by a clickable link — never an image.
    // This pipeline never gives the LLM real image URLs, so any image markdown it emits is
    // necessarily fabricated; removal is the only legitimate rendering, not a real <img>.
    const html = markdownToHtml('Here is a diagram: ![Architecture diagram](https://example.com/diagram.png) showing the flow.');
    expect(html).toBe('<p>Here is a diagram:  showing the flow.</p>');
    expect(html).not.toContain('<a ');
    expect(html).not.toContain('!');
  });

  it('still renders a real link correctly on a line that also contains a stripped image', () => {
    const html = markdownToHtml('![diagram](https://example.com/d.png)\n\nSee [the source](https://example.com/source) for details.');
    expect(html).toContain('<a href="https://example.com/source">the source</a>');
    expect(html).not.toContain('<a href="https://example.com/d.png"');
  });

  it('handles a realistic mixed document without losing structure', () => {
    const body = ['# Headline', '', 'An opening **bold** paragraph.', '', '- point one', '- point two', '', 'Closing thought.'].join('\n');
    const html = markdownToHtml(body);
    expect(html).toBe(
      [
        '<h1>Headline</h1>',
        '<p>An opening <strong>bold</strong> paragraph.</p>',
        '<ul><li>point one</li><li>point two</li></ul>',
        '<p>Closing thought.</p>',
      ].join('\n'),
    );
  });

  it('returns an empty string for empty input', () => {
    expect(markdownToHtml('')).toBe('');
  });
});

describe('markdownToHtml tables', () => {
  it('renders a pipe table with thead/tbody and th/td cells', () => {
    const md = ['| Zone | Time |', '| --- | --- |', '| Eastern | 12:00 AM |', '| Pacific | 9:00 PM |'].join('\n');
    expect(markdownToHtml(md)).toBe(
      '<table><thead><tr><th>Zone</th><th>Time</th></tr></thead><tbody>' +
        '<tr><td>Eastern</td><td>12:00 AM</td></tr>' +
        '<tr><td>Pacific</td><td>9:00 PM</td></tr>' +
        '</tbody></table>',
    );
  });

  it('tolerates missing outer pipes', () => {
    const md = ['Zone | Time', '--- | ---', 'Eastern | 12:00 AM'].join('\n');
    expect(markdownToHtml(md)).toBe(
      '<table><thead><tr><th>Zone</th><th>Time</th></tr></thead><tbody>' +
        '<tr><td>Eastern</td><td>12:00 AM</td></tr></tbody></table>',
    );
  });

  it('maps separator alignment to text-align styles', () => {
    const md = ['| Item | Price | Qty |', '| :--- | :---: | ---: |', '| A | $1 | 2 |'].join('\n');
    expect(markdownToHtml(md)).toBe(
      '<table><thead><tr><th style="text-align:left">Item</th><th style="text-align:center">Price</th>' +
        '<th style="text-align:right">Qty</th></tr></thead><tbody>' +
        '<tr><td style="text-align:left">A</td><td style="text-align:center">$1</td><td style="text-align:right">2</td></tr>' +
        '</tbody></table>',
    );
  });

  it('renders inline markup inside cells', () => {
    const md = ['| Name | Note |', '| --- | --- |', '| GTA 6 | **not** confirmed |'].join('\n');
    expect(markdownToHtml(md)).toBe(
      '<table><thead><tr><th>Name</th><th>Note</th></tr></thead><tbody>' +
        '<tr><td>GTA 6</td><td><strong>not</strong> confirmed</td></tr></tbody></table>',
    );
  });

  it('HTML-escapes raw angle brackets in cells', () => {
    const md = ['| Expr |', '| --- |', '| 5 < 10 |'].join('\n');
    expect(markdownToHtml(md)).toBe(
      '<table><thead><tr><th>Expr</th></tr></thead><tbody><tr><td>5 &lt; 10</td></tr></tbody></table>',
    );
  });

  it('keeps a table followed by a paragraph as separate blocks', () => {
    const md = ['| A | B |', '| --- | --- |', '| 1 | 2 |', '', 'After the table.'].join('\n');
    const html = markdownToHtml(md);
    expect(html).toContain('</tbody></table>');
    expect(html).toContain('<p>After the table.</p>');
    expect(html.indexOf('</tbody></table>')).toBeLessThan(html.indexOf('<p>After the table.</p>'));
  });

  it('does NOT treat a lone pipe line without a separator row as a table', () => {
    expect(markdownToHtml('a | b | c')).toBe('<p>a | b | c</p>');
  });

  it('handles the realistic GTA unlock-time table from the reviewed drafts', () => {
    const md = [
      '| US time zone | Local unlock time | Date |',
      '|---|---|---|',
      '| Eastern (ET) | 12:00 AM | Thu, Nov 19, 2026 |',
      '| Central (CT) | 11:00 PM | Wed, Nov 18, 2026 |',
      '| Pacific (PT) | 9:00 PM | Wed, Nov 18, 2026 |',
    ].join('\n');
    const html = markdownToHtml(md);
    expect(html).toContain('<th>US time zone</th>');
    expect(html).toContain('<td>Thu, Nov 19, 2026</td>');
    expect(html).toContain('<td>9:00 PM</td>');
  });

  it('renders an interlink-style internal link inside a table cell', () => {
    const md = ['| Game | Guide |', '| --- | --- |', '| GTA 6 | [pre-load guide](/news/gta-6-preload) |'].join('\n');
    expect(markdownToHtml(md)).toBe(
      '<table><thead><tr><th>Game</th><th>Guide</th></tr></thead><tbody>' +
        '<tr><td>GTA 6</td><td><a href="/news/gta-6-preload">pre-load guide</a></td></tr></tbody></table>',
    );
  });

  it('renders an interlink-style internal link inside a heading', () => {
    expect(markdownToHtml('# Read the [full guide](/real/slug) first')).toBe(
      '<h1>Read the <a href="/real/slug">full guide</a> first</h1>',
    );
  });
});

describe('markdownToHtml fenced code', () => {
  it('renders a fenced block with a language class and escaped content, no inline processing', () => {
    const md = ['```js', 'const a = 1 < 2;', 'const s = "*not italic*";', '```'].join('\n');
    expect(markdownToHtml(md)).toBe(
      '<pre><code class="language-js">const a = 1 &lt; 2;\nconst s = "*not italic*";</code></pre>',
    );
  });

  it('omits the class when no language tag is given and consumes to EOF on an unclosed fence', () => {
    expect(markdownToHtml('```\nplain **code**\n```')).toBe('<pre><code>plain **code**</code></pre>');
    expect(markdownToHtml('```py\nunclosed')).toBe('<pre><code class="language-py">unclosed</code></pre>');
  });

  it('only treats backticks at the START of a line as a fence', () => {
    // A fence marker mid-line is ordinary paragraph text (the fence regex
    // anchors on the line start, so inline code mentioning ``` elsewhere
    // can never swallow the rest of the document).
    expect(markdownToHtml('Close with ``` here.')).toBe('<p>Close with ``` here.</p>');
  });
});

describe('markdownToHtml nested lists', () => {
  it('nests one indented bullet level under the previous top-level item', () => {
    const md = ['- first', '  - nested one', '  - nested two', '- second'].join('\n');
    expect(markdownToHtml(md)).toBe(
      '<ul><li>first<ul><li>nested one</li><li>nested two</li></ul></li><li>second</li></ul>',
    );
  });

  it('nests an indented numbered list under a bullet item (and vice versa)', () => {
    const md = ['- steps', '  1. one', '  2. two'].join('\n');
    expect(markdownToHtml(md)).toBe('<ul><li>steps<ol><li>one</li><li>two</li></ol></li></ul>');
  });

  it('keeps flat lists flat', () => {
    expect(markdownToHtml('- a\n- b')).toBe('<ul><li>a</li><li>b</li></ul>');
    expect(markdownToHtml('1. a\n2. b')).toBe('<ol><li>a</li><li>b</li></ol>');
  });
});

describe('markdownToHtml table escaped pipes', () => {
  it('does not split a cell on an escaped pipe', () => {
    const md = ['| Pattern | Matches |', '| --- | --- |', '| a \\| b | yes |'].join('\n');
    expect(markdownToHtml(md)).toBe(
      '<table><thead><tr><th>Pattern</th><th>Matches</th></tr></thead><tbody>' +
        '<tr><td>a | b</td><td>yes</td></tr></tbody></table>',
    );
  });
});

describe('markdownToHtml inline code emphasis hazard', () => {
  it('does not apply bold/italic inside a code span', () => {
    expect(markdownToHtml('Use `a * b` here.')).toBe('<p>Use <code>a * b</code> here.</p>');
    expect(markdownToHtml('Use `a ** b` here.')).toBe('<p>Use <code>a ** b</code> here.</p>');
  });

  it('does not linkify bracket syntax inside a code span', () => {
    expect(markdownToHtml('Run `[text](/url)` verbatim.')).toBe('<p>Run <code>[text](/url)</code> verbatim.</p>');
  });
});
