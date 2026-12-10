import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  Info,
  PenLine,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';
import { ClientPicker, useClientMap } from '../lib/client-picker';
import {
  draftKeys,
  useBlogLists,
  useDraftJobs,
  usePreviewPayload,
  usePublishDraft,
  useStartDraft,
} from '../lib/draft-hooks';
import type { PreviewPayloadVariables } from '../lib/draft-hooks';
import type { CoverImageInput, DraftJob, PublishDraftResult } from '../lib/draft-types';
import { ACTIVE_DRAFT_STATUSES } from '../lib/draft-types';
import {
  Card,
  ErrorNote,
  Field,
  GhostButton,
  inputCls,
  PrimaryButton,
  Spinner,
} from '../components/ui';
import { cn } from '../components/ui';

function formatJobTime(value: number | string | null | undefined): string {
  if (value === null || value === undefined) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? '—'
    : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const STATUS_TONE: Record<string, string> = {
  COMPLETED: 'bg-accent-wash text-accent',
  FAILED: 'bg-danger-wash text-danger',
  PENDING: 'bg-paper text-ink-soft border border-line',
  DRAFTING: 'bg-accent/10 text-accent',
  RESEARCHING: 'bg-accent/10 text-accent',
  SCORING: 'bg-accent/10 text-accent',
  REVISING: 'bg-accent/10 text-accent',
};

function StatusPill({ text }: { text: string }) {
  return (
    <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium', STATUS_TONE[text] ?? 'bg-paper text-ink-soft border border-line')}>
      {text}
    </span>
  );
}

function HoldPill({ text }: { text: string }) {
  return (
    <span className="rounded-full bg-[#f5edd8] px-2 py-0.5 text-[11px] font-medium text-[#8a6d1d]">
      Hold: {text}
    </span>
  );
}

/** One job's live pipeline log; auto-scrolls so an in-flight run reads like a console. */
function DraftJobLog({ entries }: { entries: DraftJob['log'] }) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const box = boxRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [entries.length]);
  if (entries.length === 0) return null;
  return (
    <div className="mb-3">
      <p className="mb-1.5 text-xs font-medium text-ink-soft">Pipeline log</p>
      <div ref={boxRef} className="max-h-64 overflow-y-auto rounded-lg border border-line bg-[#221b13] px-4 py-3">
        {entries.map((entry, i) => (
          <p
            key={i}
            className={cn(
              'font-mono text-[11px]/relaxed',
              entry.level === 'error' ? 'text-red-400' : entry.level === 'warn' ? 'text-amber-300' : 'text-[#b8ac99]',
            )}
          >
            [{new Date(entry.at).toLocaleTimeString()}] {entry.message}
          </p>
        ))}
      </div>
    </div>
  );
}

export default function DraftsSection() {
  const [clientKey, setClientKey] = useState('');
  const clientMap = useClientMap();
  const client = clientMap.get(clientKey) ?? null;

  const start = useStartDraft();
  const jobsQuery = useDraftJobs(client?.blogUuid ?? null);
  const queryClient = useQueryClient();

  const [topic, setTopic] = useState('');
  const [writerSlug, setWriterSlug] = useState('');
  const [targetQuery, setTargetQuery] = useState('');
  const [startedJobId, setStartedJobId] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [shipping, setShipping] = useState<DraftJob | null>(null);
  const [showTopicGuide, setShowTopicGuide] = useState(false);
  const [showBriefFields, setShowBriefFields] = useState(false);
  const [market, setMarket] = useState('');
  const [factAnchors, setFactAnchors] = useState('');
  const [mustDo, setMustDo] = useState('');
  const [attribution, setAttribution] = useState('');
  const [neverWrite, setNeverWrite] = useState('');
  const [formatPlan, setFormatPlan] = useState('');
  const [externalLinks, setExternalLinks] = useState('');

  const invalidateJobs = () =>
    void queryClient.invalidateQueries({ queryKey: draftKeys.jobs(client?.blogUuid ?? null) });

  // Optional brief fields assemble onto the topic in the standard EQ research-brief
  // format, so EQ-CE always receives one instruction string.
  const briefSections: string[] = [];
  if (market.trim()) briefSections.push(`Market: ${market.trim()}`);
  if (factAnchors.trim()) briefSections.push(`FACT ANCHORS (re-verify at writing time):\n${factAnchors.trim()}`);
  if (mustDo.trim()) briefSections.push(`WHAT THE ARTICLE MUST DO:\n${mustDo.trim()}`);
  if (attribution.trim()) briefSections.push(`ATTRIBUTION LANGUAGE:\n${attribution.trim()}`);
  if (neverWrite.trim()) briefSections.push(`NEVER WRITE:\n${neverWrite.trim()}`);
  if (formatPlan.trim()) briefSections.push(`Format:\n${formatPlan.trim()}`);
  if (externalLinks.trim()) briefSections.push(`External links (exact, authoritative only):\n${externalLinks.trim()}`);
  const assembledTopic = briefSections.length > 0
    ? `${topic.trim()}\n\n${briefSections.join('\n\n')}`
    : topic.trim();

  async function handleStart() {
    if (!client) return;
    const started = await start.mutateAsync({
      topic: assembledTopic,
      writerSlug: writerSlug.trim(),
      site: client.domain,
      blogUuid: client.blogUuid,
      targetQuery: targetQuery.trim() || undefined,
    });
    setStartedJobId(started.jobId);
    setExpanded(started.jobId);
    setMarket(''); setFactAnchors(''); setMustDo(''); setAttribution('');
    setNeverWrite(''); setFormatPlan(''); setExternalLinks('');
    invalidateJobs();
  }

  const jobs = jobsQuery.data ?? [];
  return (
    <div className="space-y-6">
      <Card
        title="Start a draft"
        subtitle="Pick a client, then draft an article in a chosen author's voice. The job returns immediately — the list below tracks it live. A full research brief can go straight into the topic box, or be built from the optional brief fields."
      >
        <div className="mb-4 max-w-md">
          <ClientPicker value={clientKey} onChange={setClientKey} />
        </div>
        {client && (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-xs font-medium tracking-wide text-ink-soft uppercase">Topic *</span>
                  <button type="button" onClick={() => setShowTopicGuide((v) => !v)} className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
                    <Info size={12} /> {showTopicGuide ? 'Hide format guide' : 'How to structure a topic'}
                  </button>
                </div>
                <textarea
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                  rows={4}
                  className={inputCls}
                  placeholder="Working headline — or paste a full research brief here"
                />
              </div>
              <Field label="Writer slug *">
                <input value={writerSlug} onChange={(e) => setWriterSlug(e.target.value)} className={inputCls} placeholder="e.g. sam-lee" />
              </Field>
              {showTopicGuide && (
                <div className="col-span-2 rounded-lg border border-accent/20 bg-accent-wash/60 p-4 text-xs text-ink-soft">
                  <p className="mb-2 font-semibold text-ink">The best-results topic structure (the EQ research-brief format)</p>
                  <ol className="ml-4 list-decimal space-y-1">
                    <li><span className="font-medium text-ink">Working headline</span> — the article's proposed H1, as the first line.</li>
                    <li><span className="font-medium text-ink">Market</span> — e.g. "US first, UK second."</li>
                    <li><span className="font-medium text-ink">Fact anchors</span> — VERIFIED / REPORTED / CONTEXT-ONLY bullets, each carrying its exact source URL.</li>
                    <li><span className="font-medium text-ink">What the article must do</span> — numbered editorial requirements.</li>
                    <li><span className="font-medium text-ink">Attribution language</span> — which facts to state as fact and which to attribute.</li>
                    <li><span className="font-medium text-ink">Never write</span> — explicit prohibitions: wrong dates, overclaims, bypass instructions.</li>
                    <li><span className="font-medium text-ink">Format + external links</span> — article type, section skeleton, then 3–5 authoritative links.</li>
                  </ol>
                  <p className="mt-2">
                    Either paste a complete brief straight into the topic box, or fill the optional brief
                    fields below — they are assembled onto the topic in exactly this format.
                  </p>
                </div>
              )}
              <Field label="Site">
                <input value={client.domain} disabled className={inputCls} />
              </Field>
              <Field label="Target query (optional)">
                <input value={targetQuery} onChange={(e) => setTargetQuery(e.target.value)} className={inputCls} placeholder="Search query this draft should rank for" />
              </Field>
            </div>

            <div className="mt-4">
              <button type="button" onClick={() => setShowBriefFields((v) => !v)} className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
                {showBriefFields ? <ChevronDown size={13} /> : <ChevronRight size={13} />} Brief details (optional)
              </button>
              {showBriefFields && (
                <div className="mt-3 grid grid-cols-1 gap-4 rounded-lg border border-line p-4 sm:grid-cols-2">
                  <Field label="Market">
                    <input value={market} onChange={(e) => setMarket(e.target.value)} className={inputCls} placeholder="US first, UK second." />
                  </Field>
                  <Field label="Format / section plan">
                    <input value={formatPlan} onChange={(e) => setFormatPlan(e.target.value)} className={inputCls} placeholder="Deadline explainer: direct answer, how to check, what to do…" />
                  </Field>
                  <div className="sm:col-span-2">
                    <Field label="Fact anchors (one per line, VERIFIED / REPORTED / CONTEXT ONLY, with source URLs)">
                      <textarea value={factAnchors} onChange={(e) => setFactAnchors(e.target.value)} rows={3} className={cn(inputCls, 'font-mono text-xs')} placeholder={'- VERIFIED — <fact with exact dates and scope>\n  Source: <url>'} />
                    </Field>
                  </div>
                  <div className="sm:col-span-2">
                    <Field label="What the article must do (numbered)">
                      <textarea value={mustDo} onChange={(e) => setMustDo(e.target.value)} rows={3} className={cn(inputCls, 'font-mono text-xs')} placeholder={'1. <editorial requirement>\n2. <editorial requirement>'} />
                    </Field>
                  </div>
                  <div className="sm:col-span-2">
                    <Field label="Attribution language">
                      <textarea value={attribution} onChange={(e) => setAttribution(e.target.value)} rows={2} className={cn(inputCls, 'font-mono text-xs')} placeholder={'- <what to state as fact, with which page linked>\n- <what to attribute: "according to…">'} />
                    </Field>
                  </div>
                  <div className="sm:col-span-2">
                    <Field label="Never write">
                      <textarea value={neverWrite} onChange={(e) => setNeverWrite(e.target.value)} rows={2} className={cn(inputCls, 'font-mono text-xs')} placeholder={'- <prohibition>\n- <prohibition>'} />
                    </Field>
                  </div>
                  <div className="sm:col-span-2">
                    <Field label="External links (one per line, authoritative only)">
                      <textarea value={externalLinks} onChange={(e) => setExternalLinks(e.target.value)} rows={2} className={cn(inputCls, 'font-mono text-xs')} placeholder={'https://…\nhttps://…'} />
                    </Field>
                  </div>
                  <p className="text-xs text-ink-faint sm:col-span-2">
                    Filled sections are appended to the topic in the standard brief format when the draft starts.
                  </p>
                </div>
              )}
            </div>

            <div className="mt-4 flex items-center gap-3">
              <PrimaryButton onClick={() => void handleStart()} disabled={start.isPending || !topic.trim() || !writerSlug.trim()}>
                <PenLine size={14} /> {start.isPending ? 'Starting…' : 'Start draft'}
              </PrimaryButton>
              {startedJobId && <p className="text-xs text-ink-soft">Job started: <span className="font-mono">{startedJobId}</span></p>}
            </div>
            <ErrorNote message={start.error ? (start.error as Error).message : null} />
          </>
        )}
      </Card>

      {client && (
        <Card
          title={`Draft jobs — ${client.domain}`}
          subtitle="In-flight jobs refresh automatically every 5 seconds; expand a row to read the pipeline log and the draft body."
          action={
            <GhostButton onClick={() => void jobsQuery.refetch()} disabled={jobsQuery.isFetching}>
              <RefreshCw size={14} /> Refresh
            </GhostButton>
          }
        >
          <ErrorNote message={jobsQuery.error ? (jobsQuery.error as Error).message : null} />
          {jobsQuery.isLoading ? (
            <Spinner label="Loading draft jobs…" />
          ) : jobs.length === 0 ? (
            <p className="text-sm text-ink-soft">No draft jobs for this blog yet.</p>
          ) : (
            <div className="flex flex-col gap-2">
              {jobs.map((job) => {
                const inFlight = ACTIVE_DRAFT_STATUSES.includes(job.status);
                return (
                  <div key={job.jobId} className="rounded-xl border border-line bg-paper/50 p-4">
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <div className="mb-1 flex flex-wrap items-center gap-2">
                          <StatusPill text={job.status} />
                          {job.holds.map((h) => <HoldPill key={h} text={h} />)}
                          <span className="truncate text-sm font-semibold text-ink">
                            {job.topic ?? job.title ?? job.jobId}
                          </span>
                        </div>
                        {inFlight && job.currentPhase && (
                          <p className="mb-1 text-xs text-ink-soft">
                            {job.currentPhase}{job.phaseDetail ? ` — ${job.phaseDetail}` : ''}
                            {typeof job.phaseStartedAt === 'number' && (
                              <span className="text-ink-faint"> (since {formatJobTime(job.phaseStartedAt)})</span>
                            )}
                          </p>
                        )}
                        {job.status === 'FAILED' && job.errorMessage && (
                          <p className="mb-1 text-xs text-danger">{job.errorMessage}</p>
                        )}
                        {job.warning && <p className="mb-1 text-xs text-[#8a6d1d]">{job.warning}</p>}
                        <p className="text-xs text-ink-faint">
                          {job.writerSlug ? `Writer: ${job.writerSlug} · ` : ''}
                          Started {formatJobTime(job.startedAt)}
                          {job.status === 'COMPLETED' ? ` · Completed ${formatJobTime(job.completedAt)}` : ''}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <GhostButton onClick={() => setExpanded(expanded === job.jobId ? null : job.jobId)}>
                          <FileText size={13} /> {expanded === job.jobId ? 'Hide' : 'View'}
                        </GhostButton>
                        {job.status === 'COMPLETED' && (
                          <PrimaryButton onClick={() => setShipping(job)}>
                            <Upload size={13} /> Ship to blog
                          </PrimaryButton>
                        )}
                      </div>
                    </div>
                    {expanded === job.jobId && (
                      <div className="mt-3">
                        {job.title && <p className="mb-2 font-serif text-sm font-semibold text-ink">{job.title}</p>}
                        <DraftJobLog entries={job.log} />
                        <pre className="max-h-96 overflow-y-auto whitespace-pre-wrap rounded-lg border border-line bg-paper p-4 text-xs text-ink-soft">
                          {job.body ?? (inFlight ? 'Draft body appears here once the job completes.' : 'No body recorded for this job.')}
                        </pre>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}

      {shipping && client && (
        <ShipToBlogDialog
          job={shipping}
          clientKey={client.clientKey}
          onClose={() => {
            setShipping(null);
            invalidateJobs();
          }}
        />
      )}
    </div>
  );
}

/**
 * Ship a COMPLETED draft job into the client's Calliope blog as a draft article, or —
 * with an explicit typed confirmation — publish it immediately. Category/tag
 * pickers come from the live blog lists, the cover image from a URL, and a raw-payload preview (publishPreview) shows the
 * exact create-article body before anything is sent.
 */
function ShipToBlogDialog({
  job, clientKey, onClose,
}: {
  job: DraftJob;
  clientKey: string;
  onClose: () => void;
}) {
  const blog = useBlogLists(clientKey);
  const publishDraft = usePublishDraft();
  const preview = usePreviewPayload();

  const [writerSlug, setWriterSlug] = useState(job.writerSlug ?? '');
  const [categoryId, setCategoryId] = useState('');
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [slug, setSlug] = useState('');
  const [coverSource, setCoverSource] = useState<'none' | 'url'>('none');
  const [coverUrl, setCoverUrl] = useState('');
  const [coverAlt, setCoverAlt] = useState('');
  const [coverCaption, setCoverCaption] = useState('');
  const [coverCredit, setCoverCredit] = useState('');
  const [coverWidth, setCoverWidth] = useState('');
  const [coverHeight, setCoverHeight] = useState('');
  const [publish, setPublish] = useState(false);
  const [typed, setTyped] = useState('');
  const [done, setDone] = useState<PublishDraftResult | null>(null);
  const [shipError, setShipError] = useState<string | null>(null);

  const [rawOpen, setRawOpen] = useState(false);
  const [rawText, setRawText] = useState('');
  const [rawWarnings, setRawWarnings] = useState<string[]>([]);
  const [rawLoading, setRawLoading] = useState(false);
  const [rawError, setRawError] = useState<string | null>(null);

  const selectedCoverUrl = coverSource === 'url' ? coverUrl.trim() : '';
  const selectedCoverCaption = coverCaption.trim();

  /** A positive whole number of pixels, or undefined when blank/invalid. */
  function toPixels(value: string): number | undefined {
    const n = Number(value.trim());
    return value.trim() && Number.isInteger(n) && n > 0 ? n : undefined;
  }

  /** The cover image — only when a URL is given; blank optional fields are omitted. */
  function buildCoverImage(): CoverImageInput | undefined {
    if (!selectedCoverUrl) return undefined;
    const cover: CoverImageInput = { url: selectedCoverUrl };
    if (coverAlt.trim()) cover.alt = coverAlt.trim();
    if (selectedCoverCaption) cover.caption = selectedCoverCaption;
    if (coverCredit.trim()) cover.credit = coverCredit.trim();
    const width = toPixels(coverWidth);
    const height = toPixels(coverHeight);
    if (width !== undefined) cover.width = width;
    if (height !== undefined) cover.height = height;
    return cover;
  }

  // Calliope refuses to publish without a complete cover image.
  const coverImage = buildCoverImage();
  const missingForPublish = [
    !coverImage && 'image URL',
    !coverImage?.alt && 'alt text',
    coverImage?.width === undefined && 'width',
    coverImage?.height === undefined && 'height',
  ].filter((m): m is string => !!m);
  const publishBlocked = publish && missingForPublish.length > 0;

  function buildPublishVariables() {
    return {
      jobId: job.jobId,
      writerSlug: writerSlug.trim(),
      categoryId: categoryId || undefined,
      tagIds: tagIds.length ? tagIds : undefined,
      coverImage,
      publish,
      slug: slug.trim() || undefined,
    };
  }

  const previewVariables: PreviewPayloadVariables = {
    draft: {
      writerSlug: writerSlug.trim(),
      title: job.title ?? '',
      excerpt: job.excerpt ?? '',
      body: job.body ?? '',
      metaDescription: job.metadata?.metaDescription ?? '',
      tags: job.metadata?.tags ?? [],
    },
    clientKey,
    categoryId: categoryId || undefined,
    tagIds: tagIds.length ? tagIds : undefined,
    coverImage,
    publish,
    slug: slug.trim() || undefined,
  };

  async function loadRawPreview() {
    setRawLoading(true);
    setRawError(null);
    try {
      const result = await preview.mutateAsync(previewVariables);
      let pretty = result.payload;
      try {
        pretty = JSON.stringify(JSON.parse(pretty), null, 2);
      } catch {
        // not JSON — show as-is
      }
      setRawText(pretty);
      setRawWarnings(result.warnings ?? []);
    } catch (err) {
      setRawError(err instanceof Error ? err.message : 'Could not build the payload preview');
    } finally {
      setRawLoading(false);
    }
  }

  async function handleShip() {
    setShipError(null);
    try {
      const result = await publishDraft.mutateAsync(buildPublishVariables());
      setDone(result);
    } catch (err) {
      setShipError(err instanceof Error ? err.message : 'Ship failed');
    }
  }

  function toggle(list: string[], id: string, set: (v: string[]) => void) {
    set(list.includes(id) ? list.filter((u) => u !== id) : [...list, id]);
  }

  const slugPlaceholder = job.title
    ? job.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    : 'auto from title';
  const draftTags = job.metadata?.tags ?? [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4 backdrop-blur-sm">
      <div className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-xl border border-line bg-panel p-6 shadow-xl">
        {done ? (
          <div>
            <div className="mb-3 flex items-center gap-2">
              <Check className="h-5 w-5 text-accent" />
              <h2 className="font-serif text-base font-semibold text-ink">
                {done.requestedPublished ? 'Published to the blog' : 'Shipped to the blog as draft'}
              </h2>
            </div>
            <div className="space-y-2.5 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-ink-soft">Article id</span>
                <span className="font-mono text-xs text-ink">{done.articleId}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-ink-soft">Read-back matched</span>
                <span>{done.readBackMatched ? 'Yes' : 'No'}</span>
              </div>
              <p className="text-xs text-ink-faint">Open in your CMS to review it.</p>
            </div>
            {done.warnings.length > 0 && (
              <div className="mt-3">{done.warnings.map((w) => <p key={w} className="text-xs text-[#8a6d1d]">{w}</p>)}</div>
            )}
            {done.mismatches.length > 0 && (
              <div className="mt-3">{done.mismatches.map((m) => <p key={m} className="text-xs text-danger">{m}</p>)}</div>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <PrimaryButton onClick={onClose}>Close</PrimaryButton>
            </div>
          </div>
        ) : (
          <div>
            <h2 className="mb-1 font-serif text-base font-semibold text-ink">Ship to {clientKey}</h2>
            <p className="mb-4 text-sm text-ink-soft">
              <span className="font-semibold">{job.title ?? job.topic ?? job.jobId}</span> becomes a{' '}
              <span className="font-semibold">{publish ? 'published article' : 'draft article'}</span> on this blog.
            </p>

            <div className="flex flex-col gap-4">
              <Field label="Writer *">
                <input value={writerSlug} onChange={(e) => setWriterSlug(e.target.value)} className={inputCls} placeholder="Calliope author id or name slug, e.g. sam-lee" />
              </Field>

              <Field label={`Category (${blog.categories.length})`}>
                {blog.categoriesLoading ? (
                  <p className="text-xs text-ink-faint">Loading…</p>
                ) : (
                  <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className={inputCls}>
                    <option value="">No category</option>
                    {blog.categories.map((c) => (
                      <option key={c.id} value={c.id}>{c.name || c.slug || c.id}</option>
                    ))}
                  </select>
                )}
              </Field>

              <Field label={`Tags (${blog.tags.length})`}>
                {blog.tagsLoading ? (
                  <p className="text-xs text-ink-faint">Loading…</p>
                ) : blog.tags.length === 0 ? (
                  <p className="text-xs text-ink-faint">No tags on this blog.</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {blog.tags.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => toggle(tagIds, t.id, setTagIds)}
                        className={cn(
                          'rounded-full border px-2.5 py-1 text-xs',
                          tagIds.includes(t.id)
                            ? 'border-accent bg-accent text-white'
                            : 'border-line text-ink-soft hover:bg-paper',
                        )}
                      >
                        {t.name || t.slug || t.id}
                      </button>
                    ))}
                  </div>
                )}
                <p className="mt-1.5 text-[11px] text-ink-faint">
                  Picked tags replace the draft&apos;s own. If none are picked, the draft&apos;s tag names
                  {draftTags.length ? ` (${draftTags.join(', ')})` : ''} are matched to existing tags or created.
                </p>
              </Field>

              <Field label="Slug (optional)">
                <input value={slug} onChange={(e) => setSlug(e.target.value)} className={inputCls} placeholder={slugPlaceholder} />
                <p className="mt-1.5 text-[11px] text-ink-faint">
                  One segment — Calliope lowercases and hyphenates it. Leave blank to derive it from the title.
                </p>
              </Field>

              <Field label="Cover image">
                <div className="mb-2 flex flex-wrap gap-3 text-sm text-ink-soft">
                  <label className="flex cursor-pointer items-center gap-1.5">
                    <input type="radio" name="coverSource" checked={coverSource === 'none'} onChange={() => setCoverSource('none')} /> None
                  </label>
                  <label className="flex cursor-pointer items-center gap-1.5">
                    <input type="radio" name="coverSource" checked={coverSource === 'url'} onChange={() => setCoverSource('url')} /> Image URL
                  </label>
                </div>

                {coverSource === 'url' && (
                  <div className="flex flex-col gap-3">
                    <input value={coverUrl} onChange={(e) => setCoverUrl(e.target.value)} className={inputCls} placeholder="https://…" />
                    <input value={coverAlt} onChange={(e) => setCoverAlt(e.target.value)} className={inputCls} placeholder="Alt text" />
                    <div className="grid grid-cols-2 gap-3">
                      <input value={coverCaption} onChange={(e) => setCoverCaption(e.target.value)} className={inputCls} placeholder="Caption" />
                      <input value={coverCredit} onChange={(e) => setCoverCredit(e.target.value)} className={inputCls} placeholder="Credit" />
                      <input type="number" min={1} step={1} value={coverWidth} onChange={(e) => setCoverWidth(e.target.value)} className={inputCls} placeholder="Width (px)" />
                      <input type="number" min={1} step={1} value={coverHeight} onChange={(e) => setCoverHeight(e.target.value)} className={inputCls} placeholder="Height (px)" />
                    </div>
                  </div>
                )}

                {selectedCoverUrl && (
                  <div className="mt-2 flex items-start gap-3 rounded-lg border border-line p-3">
                    <img src={selectedCoverUrl} alt="" className="h-16 w-16 rounded object-cover" onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-ink">Image URL</p>
                      <p className="truncate text-[11px] text-ink-faint">{selectedCoverUrl}</p>
                      {selectedCoverCaption && <p className="truncate text-[11px] text-ink-soft">{selectedCoverCaption}</p>}
                    </div>
                  </div>
                )}
              </Field>

              <label className="flex cursor-pointer items-start gap-2.5">
                <input type="checkbox" checked={publish} onChange={(e) => { setPublish(e.target.checked); setTyped(''); }} className="mt-0.5" />
                <span className="text-sm text-ink-soft">
                  <span className="font-semibold text-ink">Publish immediately</span> — the article goes live on{' '}
                  {clientKey} instead of staying a draft. Leave unchecked to ship as a draft and publish later from your CMS.
                  <span className="mt-1 block text-[11px] text-ink-faint">
                    Publishing needs a cover image with URL, alt text, width and height.
                  </span>
                </span>
              </label>

              {publish && (
                <div>
                  {publishBlocked && (
                    <p className="mb-1.5 text-xs text-danger">
                      Can&apos;t publish yet — the cover image is missing: {missingForPublish.join(', ')}.
                    </p>
                  )}
                  <p className="mb-1.5 text-xs text-ink-soft">
                    Type <span className="font-mono font-semibold text-ink">PUBLISH</span> to confirm — this makes the article publicly visible.
                  </p>
                  <input value={typed} onChange={(e) => setTyped(e.target.value)} className={inputCls} autoFocus />
                </div>
              )}

              <div className="rounded-lg border border-line">
                <button
                  type="button"
                  onClick={() => {
                    const next = !rawOpen;
                    setRawOpen(next);
                    if (next && !rawText) void loadRawPreview();
                  }}
                  className="flex w-full items-center justify-between px-3 py-2 text-sm font-medium text-ink"
                >
                  Raw payload preview
                  <span className="text-xs text-ink-faint">{rawOpen ? 'Hide' : 'Show'}</span>
                </button>
                {rawOpen && (
                  <div className="px-3 pb-3">
                    <p className="mb-1.5 text-[11px] text-ink-faint">
                      The exact create-article body EQ will send Calliope (via its publishPreview query — nothing
                      is written and no tags are created), and the publishDraft variables this form submits.
                    </p>
                    <div className="mb-2 flex gap-2">
                      <GhostButton onClick={() => void loadRawPreview()} disabled={rawLoading}>
                        {rawLoading ? 'Building…' : 'Rebuild payload preview'}
                      </GhostButton>
                    </div>
                    {rawError && <p className="mb-2 text-xs text-danger">{rawError}</p>}
                    {rawWarnings.map((w) => <p key={w} className="mb-1 text-xs text-[#8a6d1d]">{w}</p>)}
                    {rawText && (
                      <pre className="mb-2 max-h-56 overflow-y-auto whitespace-pre-wrap rounded-lg border border-line bg-paper p-3 text-[11px] text-ink-soft">{rawText}</pre>
                    )}
                    <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-lg border border-line bg-paper p-3 text-[11px] text-ink-soft">
                      {JSON.stringify(buildPublishVariables(), null, 2)}
                    </pre>
                  </div>
                )}
              </div>
            </div>

            <ErrorNote message={shipError} />
            <div className="mt-5 flex justify-end gap-2">
              <GhostButton onClick={onClose} disabled={publishDraft.isPending}>
                <X size={14} /> Cancel
              </GhostButton>
              <PrimaryButton
                onClick={() => void handleShip()}
                disabled={publishDraft.isPending || !writerSlug.trim() || (publish && (publishBlocked || typed !== 'PUBLISH'))}
                title={publishBlocked ? `Publishing needs the cover image's ${missingForPublish.join(', ')}` : undefined}
              >
                {publishDraft.isPending
                  ? 'Shipping…'
                  : publish
                    ? 'Publish now'
                    : (<span className="inline-flex items-center gap-1.5"><Upload size={14} /> Ship as draft</span>)}
              </PrimaryButton>
            </div>
          </div>
        )}
      </div>

    </div>
  );
}
