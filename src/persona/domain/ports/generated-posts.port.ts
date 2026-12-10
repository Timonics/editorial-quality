export const GENERATED_POSTS_PORT = Symbol('GENERATED_POSTS_PORT');

/**
 * Which posts eq-ce itself wrote. A writer's persona is
 * built from the writer's own work, so these must not be part of it: otherwise every article eq-ce
 * writes teaches the persona to sound like eq-ce.
 */
export interface GeneratedPostsPort {
  /** The subset of `postUuids` that eq-ce generated. */
  generatedAmong(postUuids: readonly string[]): Promise<Set<string>>;
}
