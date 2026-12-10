import { z } from 'zod';

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    // Interface the HTTP server binds. Defaults to loopback (EQCE-009):
    // this API can spend LLM money and write articles, so it must never be
    // reachable off the machine by default. A real deployment that needs
    // external traffic opts in explicitly with HOST=0.0.0.0.
    HOST: z.string().min(1).default('127.0.0.1'),
    // Directory of the BUILT EQ dashboard (ui/ Vite output) the API serves at
    // / alongside GraphQL (src/ui-static.ts). Relative paths resolve against
    // the process cwd. Unset defaults to <cwd>/ui/dist; when the directory
    // does not exist the API boots API-only, so this is safe everywhere
    // (prod image, eq-ce CLI, dev watch).
    UI_DIST_DIR: z.string().min(1).optional(),
    LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
    // GraphQL landing page (Apollo Sandbox at /graphql in a browser). Unset: on outside production,
    // off in production.
    GRAPHQL_PLAYGROUND: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    // Apollo's CSRF prevention. On by default; turn off only to open /graphql from a browser or a
    // client that cannot send a JSON content type.
    GRAPHQL_CSRF_PREVENTION: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),

    // Cerberus (the Timonics identity service). Every GraphQL call needs a
    // Cerberus-issued RS256 JWT, verified locally against this JWKS; the
    // tenant is the token's `org` claim. Required to boot the API (and in
    // production); the CLI does not need it.
    CERBERUS_JWKS_URL: z.url().optional(),
    CERBERUS_ISSUER: z.string().min(1).default('cerberus'),
    CERBERUS_AUDIENCE: z.string().min(1).default('cerberus-clients'),

    // Cerberus OAuth2 token endpoint (POST /v1/oauth/token). EQ calls Calliope
    // as a Cerberus APP via the client_credentials grant: each client can
    // store its own app (setClientConfig cerberusApp); these are the
    // deployment-wide default app, used when a client has none (and by the
    // CLI). The app must be bound to the blog's organization and allowed the
    // CERBERUS_APP_SCOPE scope (Calliope's write routes need content:write).
    CERBERUS_TOKEN_URL: z.url().optional(),
    CERBERUS_APP_ID: z.string().min(1).optional(),
    CERBERUS_APP_SECRET: z.string().min(1).optional(),
    CERBERUS_APP_SCOPE: z.string().min(1).default('content:write'),

    // Calliope (the Timonics content API): writer corpora are read from it
    // and finished drafts are written back to it as DRAFT articles.
    // CALLIOPE_BLOG_ID is the default blog for runs with no client context
    // (the eq-ce CLI); API calls always use the client's own blog.
    CALLIOPE_BASE_URL: z.url().optional(),
    CALLIOPE_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
    CALLIOPE_BLOG_ID: z.string().min(1).optional(),
    // Comma-separated author slugs that are house/brand/utility bylines, not
    // one writer's voice — excluded from personas (see writer-corpus.ts).
    EQ_EXCLUDED_BYLINES: z.string().optional(),

    // Which LlmPort implementation DraftingModule wires up (see
    // llm.module.ts). 'anthropic' speaks the Anthropic API format, which
    // also covers any compatible provider (MiniMax, Kimi, ...) by changing
    // ANTHROPIC_BASE_URL, ANTHROPIC_API_KEY and ANTHROPIC_MODEL.
    LLM_PROVIDER: z.enum(['anthropic']).default('anthropic'),

    // Anthropic (Claude) — drafting LLM. ANTHROPIC_BASE_URL is optional and
    // defaults to Anthropic's own API; it exists so any Anthropic-SDK-
    // compatible provider can be swapped in via config alone — e.g. MiniMax
    // M3 via its documented compatibility layer at
    // https://api.minimax.io/anthropic with ANTHROPIC_MODEL=MiniMax-M3.
    ANTHROPIC_API_KEY: z.string().min(1).optional(),
    ANTHROPIC_MODEL: z.string().min(1).default('claude-sonnet-5'),
    ANTHROPIC_BASE_URL: z.url().optional(),

    // Never-fail draft pipeline retry knobs (batches B1-B3). Defaults are
    // the production values; all are env-overridable, and under jest
    // (NODE_ENV=test) unset delays collapse to ~1ms so specs need no real
    // timers. EQ_LLM_CALL_TIMEOUT_MS bounds ONE provider HTTP call (default
    // 5 min, abort via AbortController); EQ_LLM_CALL_RETRY_BASE_DELAY_MS is
    // the call-level backoff base inside the LLM adapters (2 retries on
    // 429/5xx/network); EQ_STEP_RESTART_BASE_DELAY_MS is the step-restart
    // base in DraftArticleUseCase (2 restarts of draft/score/revise, x4
    // backoff: 5s then 20s); EQ_JOB_RETRY_BASE_DELAY_MS is the whole-
    // pipeline restart base (doubling, capped at 60s, MAX_JOB_ATTEMPTS=10).
    // Sentinel review: the runtime reader in pipeline-retry-policy.ts
    // accepts 0 (parsed >= 0), and the docs there treat 0 as "no delay"
    // for the three retry-base knobs. .positive() rejected 0 at boot.
    // Use .nonnegative() here so the schema and the reader agree.
    EQ_LLM_CALL_TIMEOUT_MS: z.coerce.number().int().positive().default(300000),
    EQ_LLM_CALL_RETRY_BASE_DELAY_MS: z.coerce.number().int().nonnegative().default(2000),
    EQ_STEP_RESTART_BASE_DELAY_MS: z.coerce.number().int().nonnegative().default(5000),
    EQ_JOB_RETRY_BASE_DELAY_MS: z.coerce.number().int().nonnegative().default(5000),
    // Research-bundle disk-cache TTL (hours, default 24): the drafting
    // pipeline runs research once per job and reuses it across step
    // restarts (B2) and pipeline attempts (B3). The in-memory per-job slot
    // is cleared when the job finishes regardless; this TTL only bounds the
    // best-effort disk mirror (~/.eq-ce/cache/drafts) that survives a
    // process restart. Read via process.env in research-bundle.ts, like the
    // retry knobs above — a fault-tolerance knob, not app configuration.
    EQ_DRAFT_RESEARCH_CACHE_TTL_HOURS: z.coerce.number().int().positive().default(24),

    // Web search is ALWAYS SearXNG (self-hosted, free, unlimited — see
    // infra/searxng/). Tavily was removed: its ~1,000-credit free tier
    // couldn't sustain the drafting tool loop. SEARXNG_BASE_URL is the
    // instance address, e.g. http://localhost:8080 or
    // https://search.internal.example.com. The adapter throws
    // WebSearchNotConfiguredError when it's unset, so a missing instance
    // fails loudly at search time rather than silently unsourced drafts.
    SEARXNG_BASE_URL: z.string().min(1).optional(),

    // Postgres (prisma/schema.prisma): client configs, draft-job artifacts,
    // generated-article records. Required in production; without it the
    // CLI and dev runs fall back to local/in-memory stores.
    DATABASE_URL: z.string().min(1).optional(),
    // Encrypts secrets stored in the database (per-blog LLM API keys and app secrets).
    // New values use a scrypt KDF with a per-ciphertext salt (v2 envelope); legacy v1 rows
    // (unsalted sha256) stay decryptable until rewritten (see src/common/crypto/secret-box.ts).
    // Still keep it high-entropy RANDOM data (32+ chars), NOT a passphrase, and stable:
    // rotating it makes every stored secret unreadable.
    EQCE_SECRETS_KEY: z.string().min(32).optional(),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') {
      return;
    }
    if (!env.CERBERUS_JWKS_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['CERBERUS_JWKS_URL'],
        message: 'CERBERUS_JWKS_URL is required in production',
      });
    }
    if (!env.CALLIOPE_BASE_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['CALLIOPE_BASE_URL'],
        message: 'CALLIOPE_BASE_URL is required in production',
      });
    }
    if (!env.CERBERUS_TOKEN_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['CERBERUS_TOKEN_URL'],
        message: 'CERBERUS_TOKEN_URL is required in production',
      });
    }
    if (!env.DATABASE_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message: 'DATABASE_URL is required in production',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;
