import { Injectable, Logger, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PrismaService } from '../../common/prisma/prisma.service';
import { DraftJobStatus } from '../presentation/graphql/draft-job.type';
import { researchCacheTtlHours } from '../domain/research-bundle';
import type { VoiceMatchType } from '../presentation/graphql/voice-match.type';
import type { ArticleScoreType } from '../../scoring/presentation/graphql/article-score.type';
import type { TokenUsage } from '../domain/ports/llm.port';

export interface DraftJobLogEntry {
  /** ISO timestamp of the entry. */
  at: string;
  /** 'info' | 'warn' | 'error' — the dashboard color-codes on this. */
  level: string;
  message: string;
}

export interface DraftJob {
  jobId: string;
  status: DraftJobStatus;
  title: string | null;
  excerpt: string | null;
  body: string | null;
  metadata: { metaDescription: string; tags: string[] } | null;
  sources: string[];
  errorMessage: string | null;
  /** Set when a non-fatal supplementary step (e.g. insights) failed but drafting proceeded anyway. */
  warning: string | null;
  /**
  * Final voice-match verdict for the COMPLETED draft. By convention:
  *   voiceMatch === voiceMatchHistory[voiceMatchHistory.length - 1]
  * INVARIANT — any code path that mutates voiceMatch MUST also push the
  * same value to voiceMatchHistory so the final and last-history
  * entries never diverge (callers reading either must see the same
  * thing). Not enforced by the type system; rely on the read path
  * (DraftArticleUseCase.run) to keep them synchronized.
  */
  voiceMatch: VoiceMatchType | null;
  /** One entry per rewrite attempt (index 0 = original draft) — see voice-match.ts. Transparency into the drift trend across rewrites, same reasoning as scoreHistory. */
  voiceMatchHistory: VoiceMatchType[];
  /** Set once status is COMPLETED — see scoring/. */
  score: ArticleScoreType | null;
  /** One entry per rewrite attempt (index 0 = original draft) — see scoring/. */
  scoreHistory: ArticleScoreType[];
  rewriteCount: number;
  /**
   * Step-level restarts (batch B2): how many times a hard step (LLM draft,
   * EQ scoring, LLM revise) was re-run inside runStepWithRestart after a
   * transient failure. Distinct from rewriteCount (quality-driven revise
   * passes) — restarts here are fault-tolerance, not editing. The job-level
   * pipeline-restart count (B3) is surfaced in phaseDetail/errorMessage
   * instead, since each restart re-runs the whole pipeline.
   */
  restartCount: number;
  /** Real token usage summed across EVERY call this job made (draft + judge + every rewrite's revise + rejudge) — the basis for P4's cost benchmarking. */
  usage: TokenUsage;
  /**
   * Request context, persisted at the RESEARCHING transition. The job
   * interface historically didn't carry these (the use case held them
   * locally), but disk artifacts written at completion — the ship
   * manifest (ship-manifest.ts) — need them without re-plumbing. Null
   * only if the job died before its first transition.
   */
  writerSlug: string | null;
  site: string | null;
  topic: string | null;
  /**
   * Optional operator-supplied target search query this draft should rank
   * for (Mechanism A). Null = plain topic-driven draft (pre-Mechanism-A
   * behavior): no SERP landscape is measured and no SEO coverage metrics
   * are scored. Persisted with the other request context so the ship
   * manifest and dashboard can report what the draft targeted.
   */
  targetQuery: string | null;
  /**
   * Supporting keywords for the target query (Mechanism A2) — normalized
   * (trimmed, deduped, primary removed, capped) before storage, so the
   * dashboard and ship manifest see exactly what the pipeline used. Empty
   * array for single-keyword / plain drafts.
   */
  secondaryQueries: string[];
  /**
   * The Calliope blog this draft is for — the publish step writes to it,
   * and tenancy checks scope the job by it. Always set for jobs started
   * through the API (startDraftArticle requires it); null only for jobs
   * started by the eq-ce CLI, whose publish falls back to CALLIOPE_BLOG_ID.
   */
  blogUuid: string | null;
  /** Final plagiarism verdict set at COMPLETED (passed + span count) — ship-manifest source. */
  plagiarism: { passed: boolean; spans: number } | null;
  /**
   * Ship-stopper flags the dashboard can filter on. Non-empty means a
   * deterministic check says this draft must NOT auto-publish:
   *   'research-collapse' — the run retrieved zero source evidence, so
   *     every factual claim is ungrounded (the rewrite loop is skipped).
   *   'plagiarism-fail' — the shipped best attempt still has verbatim
   *     overlap with retrieved sources after all rewrite attempts.
   * Empty array = no deterministic ship-stopper fired (other warnings may
   * still exist; see `warning`).
   */
  holds: string[];
  /** ISO timestamp set at the terminal transition (COMPLETED/FAILED). */
  completedAt: string | null;
  /** Epoch-ms when the job was created (store.create). The listing query sorts newest-first on this. */
  startedAt: number;
  /**
   * Short identifier for the active sub-phase within `status` — e.g. 'llm-drafting',
   * 'eq-scoring', 'rewriting attempt 2 of 3'. Set fresh on every `jobs.update()` call
   * with a non-FAILED status. Null when no phase has been emitted yet (e.g. a job still
   * in PENDING before DraftArticleUseCase.run()'s first transition). Read by the
   * dashboard's stepper to render prose detail under the active pill.
   */
  currentPhase: string | null;
  /**
   * Human-readable one-liner for the current sub-phase — e.g. 'drafting for jane-doe on example.com',
   * 'rewriting attempt 2 of 3, current score: 72, threshold: 80'. Optional; null when there's
   * no extra detail worth showing beyond the phase name.
   */
  phaseDetail: string | null;
  /**
   * Epoch-ms when the current phase began, so the panel can render a per-phase timer.
   * Null when no phase has been emitted yet.
   */
  phaseStartedAt: number | null;
  /**
   * Append-only, newest-last log of everything the pipeline did — phase
   * transitions, scores vs the threshold, rewrite decisions, restarts,
   * warnings. In-memory like the job itself; capped at MAX_LOG_ENTRIES
   * (oldest dropped). The dashboard streams this live while polling.
   */
  log: DraftJobLogEntry[];
}

/**
 * In-memory job store. This is a single-process service, drafting jobs are
 * short-lived (minutes, not persisted history), and a DB isn't even
 * configured in this environment (DATABASE_URL unset). Revisit if
 * drafting needs to survive a process restart or be queryable across
 * instances.
 *
 * The ARTIFACTS (research bundles) are the exception: they are the resume
 * seam for the B3 never-fail loop — a pipeline retry must reuse completed
 * research instead of re-running it, including after a process restart and,
 * in a multi-replica deployment, on a DIFFERENT replica. So artifacts are
 * persisted: Postgres (draft_job_artifacts) whenever DATABASE_URL is set,
 * falling back to the node-local disk mirror (~/.eq-ce/cache/drafts) in
 * CLI/single-process modes without a database.
 */
@Injectable()
export class DraftJobStore {
  private readonly logger = new Logger(DraftJobStore.name);
  private readonly jobs = new Map<string, DraftJob>();
  private readonly artifacts = new Map<string, Map<string, unknown>>();
  private readonly artifactBaseDir: string;
  private readonly artifactBaseDirResolved: string;

  /**
   * @param artifactBaseDir where the best-effort artifact disk mirror lives.
   *   Defaults to ~/.eq-ce/cache/drafts. Tests inject a temp dir so suites
   *   never write to (or adopt from) the developer's real cache directory
   *   (sentinel review WARN 2026-10-27). @Optional because Nest DI otherwise
   *   tries to resolve the primitive `String` design-type as a provider and
   *   the app fails to boot (main pipeline, commit 5ef4b74) — with @Optional
   *   the container passes undefined and the default applies.
   * @param moduleRef lazy lookup of the shared PrismaService (the same
   *   ModuleRef pattern as DraftArticleUseCase's clientSettings/clientRegistry):
   *   constructor-injecting PrismaService would drag ClustersModule — and its
   *   PublishingModule import cycle — into DraftingModule, which the eq-ce CLI
   *   boots standalone. Returns null when PrismaService isn't registered (the
   *   CLI graph), and the disk mirror carries on as before.
   */
  constructor(
    @Optional() artifactBaseDir?: string,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {
    this.artifactBaseDir = artifactBaseDir ?? path.join(os.homedir(), '.eq-ce', 'cache', 'drafts');
    this.artifactBaseDirResolved = path.resolve(this.artifactBaseDir);
  }

  create(jobId: string): DraftJob {
    const job: DraftJob = {
      jobId,
      status: DraftJobStatus.PENDING,
      title: null,
      excerpt: null,
      body: null,
      metadata: null,
      sources: [],
      errorMessage: null,
      warning: null,
      voiceMatch: null,
      voiceMatchHistory: [],
      score: null,
      scoreHistory: [],
      rewriteCount: 0,
      restartCount: 0,
      usage: { inputTokens: 0, outputTokens: 0 },
      writerSlug: null,
      site: null,
      topic: null,
      targetQuery: null,
      secondaryQueries: [],
      blogUuid: null,
      plagiarism: null,
      holds: [],
      completedAt: null,
      currentPhase: null,
      phaseDetail: null,
      phaseStartedAt: null,
      log: [{ at: new Date().toISOString(), level: 'info', message: 'Job created — waiting for the pipeline to pick it up' }],
      startedAt: Date.now(),
    };
    this.jobs.set(jobId, job);
    return job;
  }

  private static readonly MAX_LOG_ENTRIES = 500;

  /** Append one entry to the job's live log, dropping the oldest past the cap. */
  appendLog(jobId: string, level: string, message: string): void {
    const job = this.jobs.get(jobId);
    if (!job) return;
    job.log.push({ at: new Date().toISOString(), level, message });
    if (job.log.length > DraftJobStore.MAX_LOG_ENTRIES) {
      job.log.splice(0, job.log.length - DraftJobStore.MAX_LOG_ENTRIES);
    }
  }

  update(jobId: string, patch: Partial<Omit<DraftJob, 'jobId'>>): void {
    const job = this.jobs.get(jobId);
    if (!job) return;
    Object.assign(job, patch);
  }

  get(jobId: string): DraftJob | null {
    return this.jobs.get(jobId) ?? null;
  }

  /**
   * Listing for the draftJobs query: all known jobs, newest-first by
   * startedAt, optionally filtered by blogUuid and/or status, capped at
   * limit (default DEFAULT_LIST_LIMIT). Jobs live only in this process's
   * memory (see the class docstring) — the listing is inherently
   * per-instance and short-lived, matching the jobs' own lifetime.
   */
  list(filter: { blogUuid?: string | null; status?: DraftJobStatus | null; limit?: number | null } = {}): DraftJob[] {
    const limit = filter.limit && filter.limit > 0 ? filter.limit : DraftJobStore.DEFAULT_LIST_LIMIT;
    const all = [...this.jobs.values()]
      .filter((job) => (filter.blogUuid ? job.blogUuid === filter.blogUuid : true))
      .filter((job) => (filter.status ? job.status === filter.status : true))
      .sort((a, b) => b.startedAt - a.startedAt);
    return all.slice(0, limit);
  }

  private static readonly DEFAULT_LIST_LIMIT = 50;

  private prismaProvider: PrismaService | null | undefined;

  /**
   * Lazy PrismaService resolution — see the constructor's moduleRef param.
   * A lookup failure is logged ONCE (the undefined→null cache bounds the
   * catch to a single execution per process) and the disk mirror keeps
   * serving; artifact persistence is best-effort by contract, never
   * correctness (sentinel round-2 WARN: silently caching null forever
   * without a log was the defect).
   */
  private prisma(): PrismaService | null {
    if (this.prismaProvider === undefined) {
      try {
        this.prismaProvider = this.moduleRef?.get(PrismaService, { strict: false }) ?? null;
      } catch (e) {
        this.logger.warn(
          `PrismaService lookup failed; draft artifacts fall back to the disk mirror (${(e as Error).message})`,
        );
        this.prismaProvider = null;
      }
    }
    return this.prismaProvider;
  }

  /** Postgres carries the artifacts only when a database is configured AND the shared client is available. */
  private dbArtifactsEnabled(): boolean {
    return !!process.env.DATABASE_URL && this.prisma() !== null;
  }

  /**
   * TTL validation shared by both mirrors: the artifact's payload must carry
   * an ISO `createdAt` (ResearchBundle does), parseable and within
   * EQ_DRAFT_RESEARCH_CACHE_TTL_HOURS — a legacy or hand-written artifact
   * must not bypass the TTL by omitting the stamp (sentinel review WARN
   * 2026-10-27). Content validation (fingerprint, provider/model) is the
   * caller's job — this store is intentionally content-agnostic.
   */
  private isFresh(value: unknown): boolean {
    const createdAt = (value as { createdAt?: unknown })?.createdAt;
    if (typeof createdAt !== 'string') return false;
    const ageMs = Date.now() - Date.parse(createdAt);
    return Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= researchCacheTtlHours() * 3_600_000;
  }

  /**
   * TTL check for a Postgres row: the ROW's createdAt is authoritative for DB
   * artifacts (sentinel review NIT 2026-10-28) — the upsert stamps it on every
   * write, so it tracks the actual last-save time even when the payload stamp
   * is older, and the @@index([createdAt]) serves both this check and the
   * opportunistic pruning delete. Same TTL constant as the payload check.
   */
  private isDbRowFresh(row: { createdAt: Date }): boolean {
    const ageMs = Date.now() - row.createdAt.getTime();
    return Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= researchCacheTtlHours() * 3_600_000;
  }

  /**
   * Intermediate stage artifacts (research bundles) keyed per job — the
   * resume seam for a failed write phase. Written through: in-memory slot
   * first (so the running pipeline always sees its own save), then Postgres
   * when available, else the best-effort disk mirror. All persistence is
   * best-effort: a lost artifact only costs re-research, never correctness.
   *
   * jobIds are the randomUUID() ids minted internally by the use case and are
   * never user-supplied — that global uniqueness is the tenant-isolation
   * boundary for draft_job_artifacts (schema documents the invariant; sentinel
   * review WARN 2026-10-28).
   */
  async saveArtifact(jobId: string, key: string, value: unknown): Promise<void> {
    let slot = this.artifacts.get(jobId);
    if (!slot) {
      slot = new Map();
      this.artifacts.set(jobId, slot);
    }
    slot.set(key, value);
    if (this.dbArtifactsEnabled()) {
      const prisma = this.prisma()!;
      try {
        await prisma.draftJobArtifact.upsert({
          where: { jobId_key: { jobId, key } },
          create: { jobId, key, data: value as Prisma.InputJsonValue },
          update: { data: value as Prisma.InputJsonValue, createdAt: new Date() },
        });
        // Opportunistic pruning so abandoned rows (jobs that never completed
        // and never call clearArtifacts) don't grow the table unbounded
        // (sentinel review NIT 2026-10-28). The row's createdAt — not the
        // payload stamp — is the authoritative TTL clock, so the @@index on
        // created_at actually serves this delete. Pruning failure must never
        // fail the save.
        try {
          await prisma.draftJobArtifact.deleteMany({
            where: { createdAt: { lt: new Date(Date.now() - researchCacheTtlHours() * 3_600_000) } },
          });
        } catch {
          // best-effort, same contract as the mirror path
        }
        return;
      } catch (e) {
        // Best-effort by contract — keep the disk mirror as a backup so a
        // transient DB error doesn't silently cost a re-research on restart.
        this.logger.warn(`draft artifact ${jobId}/${key} DB write failed; disk mirror kept instead (${(e as Error).message})`);
      }
    }
    this.writeArtifactsDiskBestEffort(jobId, slot);
  }

  /**
   * Artifact lookup: memory first, then Postgres (when available), then the
   * disk mirror. A hit from either durable store is adopted into memory
   * WITHOUT re-writing it (the store already holds exactly this value —
   * re-stringifying + write on every read was pure blocking I/O in the
   * request path, sentinel review WARN 2026-10-27).
   *
   * Read order is unified (sentinel review CRITICAL/WARNs 2026-10-28): the DB
   * branch returns early ONLY on a fresh row hit. A DB miss, a stale row, or
   * a DB read error all fall through to the disk mirror. Without this, the
   * documented save fallback ("DB write failed; disk mirror kept instead")
   * was write-only: the value written to disk on a failed DB write was never
   * read back, silently discarding completed research under exactly the
   * failure the mirror exists for.
   */
  async getArtifact(jobId: string, key: string): Promise<unknown> {
    const hit = this.artifacts.get(jobId)?.get(key);
    if (hit !== undefined) return hit;
    if (this.dbArtifactsEnabled()) {
      const prisma = this.prisma()!;
      try {
        const row = await prisma.draftJobArtifact.findUnique({ where: { jobId_key: { jobId, key } } });
        if (row) {
          if (this.isDbRowFresh(row)) {
            this.adoptIntoMemory(jobId, key, row.data);
            return row.data;
          }
          // Stale row: prune it best-effort, then fall through to the disk
          // mirror — a fresher copy may live there (e.g. written by the save
          // fallback after a prior stale DB write).
          try {
            await prisma.draftJobArtifact.delete({ where: { jobId_key: { jobId, key } } });
          } catch {
            // best-effort, same contract as the mirror path
          }
        }
        // Miss or stale: fall through to the disk mirror below.
      } catch (e) {
        this.logger.warn(`draft artifact ${jobId}/${key} DB read failed; trying disk mirror (${(e as Error).message})`);
      }
    }
    const fromDisk = this.readArtifactsDiskBestEffort(jobId);
    if (!fromDisk || !Object.prototype.hasOwnProperty.call(fromDisk, key)) return undefined;
    const value = fromDisk[key];
    if (!this.isFresh(value)) return undefined;
    this.adoptIntoMemory(jobId, key, value);
    return value;
  }

  private adoptIntoMemory(jobId: string, key: string, value: unknown): void {
    let slot = this.artifacts.get(jobId);
    if (!slot) {
      slot = new Map();
      this.artifacts.set(jobId, slot);
    }
    slot.set(key, value);
  }

  async clearArtifacts(jobId: string): Promise<void> {
    this.artifacts.delete(jobId);
    if (this.dbArtifactsEnabled()) {
      try {
        await this.prisma()!.draftJobArtifact.deleteMany({ where: { jobId } });
      } catch {
        // best-effort, same contract as the mirror path
      }
    }
    const file = this.artifactPath(jobId);
    if (file === null) return;
    try {
      fs.rmSync(file, { force: true });
    } catch {
      // best-effort, same contract as the write path
    }
  }

  /**
   * Disk-mirror path for a job's artifacts. The jobId is NEVER interpolated
   * raw into the path: encodeURIComponent neutralizes separators ('../' →
   * '..%2F'), and the resolved path is additionally asserted to stay under
   * the cache dir — otherwise the store silently skips disk (null), so a
   * hostile jobId can neither write outside the cache dir nor make
   * clearArtifacts rmSync an out-of-tree path (sentinel review WARN
   * 2026-10-27). Production jobIds are randomUUID() today; this is
   * defense-in-depth, not a fix for a live caller.
   */
  private artifactPath(jobId: string): string | null {
    const file = path.resolve(this.artifactBaseDir, `${encodeURIComponent(jobId)}.json`);
    if (file !== this.artifactBaseDirResolved && !file.startsWith(this.artifactBaseDirResolved + path.sep)) {
      return null;
    }
    return file;
  }

  private writeArtifactsDiskBestEffort(jobId: string, slot: Map<string, unknown>): void {
    try {
      const file = this.artifactPath(jobId);
      if (file === null) return;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(Object.fromEntries(slot)), { encoding: 'utf-8', mode: 0o600 });
    } catch {
      // Best-effort by contract: a lost mirror only costs re-research on a
      // process restart, never correctness.
    }
  }

  private readArtifactsDiskBestEffort(jobId: string): Record<string, unknown> | null {
    try {
      const file = this.artifactPath(jobId);
      if (file === null) return null;
      const raw = fs.readFileSync(file, 'utf-8');
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
      return null;
    } catch {
      return null;
    }
  }
}
