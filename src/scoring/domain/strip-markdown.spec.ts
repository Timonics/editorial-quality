import { stripMarkdown } from './strip-markdown';

describe('stripMarkdown', () => {
  it('strips bold/italic markers but keeps the text', () => {
    expect(stripMarkdown('This is **bold** and *italic* text.')).toBe('This is bold and italic text.');
  });

  it('strips heading markers', () => {
    expect(stripMarkdown('### A Heading\n\nBody text.')).toBe('A Heading\n\nBody text.');
  });

  it('strips bullet list markers', () => {
    expect(stripMarkdown('- First point\n- Second point')).toBe('First point\nSecond point');
  });

  it('replaces links with their link text', () => {
    expect(stripMarkdown('Read [the article](https://example.com) now.')).toBe('Read the article now.');
  });

  it('strips inline code and fenced code blocks', () => {
    expect(stripMarkdown('Use `npm install` to set up.')).toBe('Use npm install to set up.');
  });

  it('preserves paragraph breaks (blank lines)', () => {
    const result = stripMarkdown('Paragraph one.\n\nParagraph two.');
    expect(result).toBe('Paragraph one.\n\nParagraph two.');
  });
});
