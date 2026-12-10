import { config as dotenvConfig } from 'dotenv';

let dotenvLoaded = false;

/**
 * Load `.env` from the current directory once per process. A missing or
 * malformed file is not an error: env vars may be set another way.
 */
export function ensureDotenvLoaded(): void {
  if (dotenvLoaded) return;
  dotenvLoaded = true;
  try {
    dotenvConfig();
  } catch {
    // dotenv throws on a malformed .env; treat it as "no .env".
  }
}

/**
 * The Calliope blog a CLI command acts on: an explicit --blog-uuid, else
 * CALLIOPE_BLOG_ID. Writer feedback and scoring weights are kept per blog
 * (one blog = one client = one tenant), so a command that reads or writes
 * them must know which blog — there is no blog-less store to fall back to.
 */
export function cliBlogId(explicit?: string): string {
  ensureDotenvLoaded();
  const blogId = explicit?.trim() || process.env.CALLIOPE_BLOG_ID?.trim();
  if (!blogId) {
    throw new Error('No blog: pass --blog-uuid <calliope-blog-id> or set CALLIOPE_BLOG_ID (feedback and writer weights are kept per blog).');
  }
  return blogId;
}
