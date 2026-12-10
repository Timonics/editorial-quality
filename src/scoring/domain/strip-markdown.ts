/**
 * Lightweight markdown stripper for a drafted article body before any
 * mechanical metric touches it — un-stripped markdown corrupts word
 * counts (`**word**` isn't tokenized as `word`), paragraph splitting
 * (a heading line breaks paragraph boundaries oddly), and jargon
 * detection (`#`/`-` bullet markers can look like one-word
 * "sentences"). Same lightweight-regex philosophy as
 * src/benchmark/domain/article-structure.ts's stripTags/decodeEntities
 * (not literally reusable — that strips HTML, this strips markdown —
 * but the same "good enough, not a real parser" house style).
 */
export function stripMarkdown(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ') // fenced code blocks
    .replace(/`([^`]+)`/g, '$1') // inline code
    .replace(/^#{1,6}\s+/gm, '') // headings
    .replace(/^>\s?/gm, '') // blockquotes
    .replace(/^\s*[-*+]\s+/gm, '') // bullet list markers
    .replace(/^\s*\d+\.\s+/gm, '') // numbered list markers
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // links -> link text
    .replace(/(\*\*\*|___)(.+?)\1/g, '$2') // bold+italic
    .replace(/(\*\*|__)(.+?)\1/g, '$2') // bold
    .replace(/(\*|_)(.+?)\1/g, '$2') // italic
    .replace(/^-{3,}\s*$/gm, '') // horizontal rules
    .replace(/[ \t]+/g, ' ')
    .trim();
}
