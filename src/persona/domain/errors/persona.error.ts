/** Persona-specific: a writer exists and isn't excluded, but their sample can't support a reliable style signal. */
export class WriterInsufficientContentError extends Error {
  constructor(readonly slug: string, readonly reason: string) {
    super(`Cannot compute a reliable persona for "${slug}": ${reason}`);
    this.name = 'WriterInsufficientContentError';
  }
}
