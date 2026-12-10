import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { ClientPicker } from '../lib/client-picker';
import { useClientMap } from '../lib/client-picker';
import {
  useWriterFeedback,
  useWriterPersona,
  useWriterWeights,
} from '../lib/writer-hooks';
import type { WriterCategoryWeights } from '../lib/writer-types';
import {
  Card,
  ConfirmDialog,
  ErrorNote,
  Field,
  GhostButton,
  inputCls,
  PrimaryButton,
  Spinner,
} from '../components/ui';
import { cn } from '../components/ui';

const WEIGHT_CATEGORIES: { key: keyof WriterCategoryWeights['weights']; label: string }[] = [
  { key: 'ACCURACY', label: 'Accuracy' },
  { key: 'CLARITY_READABILITY', label: 'Clarity' },
  { key: 'EDITORIAL', label: 'Editorial' },
  { key: 'SEO', label: 'SEO' },
  { key: 'SOURCES_EVIDENCE', label: 'Sources' },
  { key: 'STRUCTURE_FLOW', label: 'Structure' },
];

function formatDate(value?: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? '—'
    : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function WeightsDetail({ weights }: { weights: WriterCategoryWeights }) {
  return (
    <div>
      <div className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-3">
        {WEIGHT_CATEGORIES.map(({ key, label }) => (
          <div key={key} className="flex items-center justify-between rounded-lg border border-line bg-paper px-4 py-3">
            <span className="text-sm text-ink-soft">{label}</span>
            <span className="text-sm font-semibold text-ink">{weights.weights[key].toFixed(2)}</span>
          </div>
        ))}
      </div>
      <p className="text-xs text-ink-faint">
        Derived from {weights.derivedFromSubmissions} feedback submissions
        {weights.recalibratedAt ? ` · last recalibrated ${formatDate(weights.recalibratedAt)}` : ''}
      </p>
    </div>
  );
}

export default function WritersSection() {
  const [clientKey, setClientKey] = useState('');
  const clientMap = useClientMap();
  const client = clientMap.get(clientKey) ?? null;

  const [writerSlug, setWriterSlug] = useState('');
  const [activeSlug, setActiveSlug] = useState('');
  const slug = activeSlug || writerSlug.trim();

  const persona = useWriterPersona(clientKey, slug);
  const weights = useWriterWeights(clientKey, slug);
  const feedback = useWriterFeedback(clientKey, slug);
  const [confirmRecalibrate, setConfirmRecalibrate] = useState(false);

  return (
    <div className="space-y-6">
      <Card
        title="Writers"
        subtitle="Persona, scoring weights and feedback for one of a client's authors. Enter the writer's Calliope author id, or the author's name as a slug (e.g. sam-lee)."
      >
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-full max-w-xs">
            <ClientPicker value={clientKey} onChange={(k) => { setClientKey(k); setActiveSlug(''); }} />
          </div>
          <div className="w-64">
            <Field label="Writer (author id or name slug) *">
              <input value={writerSlug} onChange={(e) => setWriterSlug(e.target.value)} className={inputCls} placeholder="author id, or e.g. sam-lee" />
            </Field>
          </div>
          <PrimaryButton onClick={() => setActiveSlug(writerSlug.trim())} disabled={!client || !writerSlug.trim()}>
            Load writer
          </PrimaryButton>
        </div>
      </Card>

      {client && slug && (
        <>
          <Card title={`Persona — ${slug}`} subtitle="Voice profile computed from the writer's real sampled articles.">
            {persona.isLoading ? (
              <Spinner label="Loading persona…" />
            ) : persona.error ? (
              <p className="text-sm text-danger">{persona.error.message}</p>
            ) : persona.persona ? (
              <div>
                <div className="mb-3 flex items-center gap-2">
                  <span
                    className={cn(
                      'rounded-full px-2 py-0.5 text-[11px] font-medium',
                      persona.persona.confidence === 'high'
                        ? 'bg-accent-wash text-accent'
                        : persona.persona.confidence === 'medium'
                          ? 'bg-[#f5edd8] text-[#8a6d1d]'
                          : 'bg-danger-wash text-danger',
                    )}
                  >
                    {persona.persona.confidence} confidence
                  </span>
                  <span className="text-xs text-ink-faint">{persona.persona.articleCount} articles sampled</span>
                </div>
                <p className="mb-4 text-sm text-ink-soft">{persona.persona.description}</p>
                <h3 className="mb-2 text-sm font-bold text-ink">Measured voice targets</h3>
                <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                  {Object.entries(persona.persona.voiceTargets).map(([k, v]) => (
                    <div key={k} className="flex items-center justify-between rounded-lg border border-line/60 bg-paper px-3 py-2">
                      <span className="mr-2 truncate text-[11px] text-ink-faint">{k}</span>
                      <span className="text-xs font-semibold text-ink">{Number(v).toFixed(2)}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </Card>

          <Card
            title="Scoring weights"
            subtitle="Per-category EQ weights. Equal (1.0) until recalibrated from editor feedback."
            action={
              <GhostButton onClick={() => setConfirmRecalibrate(true)} disabled={weights.isRecalibrating}>
                <RefreshCw size={14} /> {weights.isRecalibrating ? 'Recalibrating…' : 'Recalibrate'}
              </GhostButton>
            }
          >
            {weights.isLoading ? (
              <Spinner label="Loading weights…" />
            ) : weights.error ? (
              <p className="text-sm text-danger">{weights.error.message}</p>
            ) : weights.weights ? (
              <WeightsDetail weights={weights.weights} />
            ) : null}
            <ErrorNote message={weights.recalibrateError ? weights.recalibrateError.message : null} />
          </Card>

          <Card title="Editor feedback" subtitle="Aggregated reviews logged for this writer.">
            {feedback.isLoading ? (
              <Spinner label="Loading feedback…" />
            ) : feedback.error ? (
              <p className="text-sm text-danger">{feedback.error.message}</p>
            ) : feedback.summary ? (
              <div>
                <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
                  <div className="rounded-lg border border-line bg-paper p-3">
                    <p className="mb-1 text-xs text-ink-faint">Total reviews</p>
                    <p className="text-xl font-semibold text-ink">{feedback.summary.totalSubmissions}</p>
                  </div>
                  <div className="rounded-lg border border-line bg-paper p-3">
                    <p className="mb-1 text-xs text-ink-faint">Voice pass</p>
                    <p className="text-xl font-semibold text-accent">{feedback.summary.voicePassCount}</p>
                  </div>
                  <div className="rounded-lg border border-line bg-paper p-3">
                    <p className="mb-1 text-xs text-ink-faint">Voice fail</p>
                    <p className="text-xl font-semibold text-danger">{feedback.summary.voiceFailCount}</p>
                  </div>
                  <div className="rounded-lg border border-line bg-paper p-3">
                    <p className="mb-1 text-xs text-ink-faint">Pass rate</p>
                    <p className="text-xl font-semibold text-ink">
                      {feedback.summary.voicePassRate === null ? '—' : `${(feedback.summary.voicePassRate * 100).toFixed(0)}%`}
                    </p>
                  </div>
                </div>
                {feedback.summary.recentNotes.length > 0 && (
                  <>
                    <h3 className="mb-2 text-sm font-bold text-ink">Recent notes</h3>
                    <div className="flex flex-col gap-2">
                      {feedback.summary.recentNotes.slice(0, 5).map((n, i) => (
                        <div key={i} className="rounded-lg border border-line/60 bg-paper px-4 py-2.5">
                          <p className="text-sm text-ink-soft">{n.note}</p>
                          <p className="mt-0.5 text-xs text-ink-faint">{formatDate(n.submittedAt)}</p>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            ) : null}
          </Card>
        </>
      )}

      <ConfirmDialog
        open={confirmRecalibrate}
        title={`Recalibrate weights for ${slug}?`}
        body={
          <p>
            EQ-CE re-derives this writer's per-category scoring weights from their accumulated editor
            feedback. This replaces the current weights.
          </p>
        }
        confirmLabel="Recalibrate"
        busy={weights.isRecalibrating}
        onCancel={() => setConfirmRecalibrate(false)}
        onConfirm={() => {
          weights.recalibrate().then(
            () => setConfirmRecalibrate(false),
            () => undefined, // recalibrateError surfaces on the card
          );
        }}
      />
    </div>
  );
}
