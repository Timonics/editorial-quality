export class WriterNotFoundError extends Error {
  constructor(readonly slug: string) {
    super(`No writer found with slug "${slug}" on this blog.`);
    this.name = 'WriterNotFoundError';
  }
}

/** Two authors on the blog have names that slugify to the same handle — the caller must use the author id. */
export class AmbiguousWriterError extends Error {
  constructor(
    readonly slug: string,
    readonly authorIds: readonly string[],
  ) {
    super(
      `"${slug}" matches ${authorIds.length} authors on this blog (ids: ${authorIds.join(', ')}). ` +
        'Pass the author id instead of the name.',
    );
    this.name = 'AmbiguousWriterError';
  }
}

export class WriterExcludedError extends Error {
  constructor(readonly slug: string) {
    super(
      `"${slug}" is a known non-individual or non-editorial byline (see writer-corpus.ts's ` +
        'isNonIndividualByline), not an individual writer\'s voice — cannot compute a persona for it.',
    );
    this.name = 'WriterExcludedError';
  }
}
