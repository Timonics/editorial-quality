import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { ClientPicker, useClientMap } from '../lib/client-picker';
import {
  thresholdKeys,
  useCalibrationRun,
  useSiteThreshold,
  useStartCalibration,
} from '../lib/threshold-hooks';
import type { SiteThreshold } from '../lib/threshold-types';
import {
  Card,
  ConfirmDialog,
  ErrorNote,
  GhostButton,
  Spinner,
} from '../components/ui';
import { cn } from '../components/ui';

const CATEGORIES: { key: keyof SiteThreshold['categoryFloors']; label: string }[] = [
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

export default function ThresholdsSection() {
  const [clientKey, setClientKey] = useState('');
  const clientMap = useClientMap();
  const client = clientMap.get(clientKey) ?? null;
  const site = client?.domain ?? '';

  const [confirmCalibrate, setConfirmCalibrate] = useState(false);
  const [runId, setRunId] = useState('');
  const invalidatedFor = useRef('');
  const queryClient = useQueryClient();

  const thresholdQuery = useSiteThreshold(site);
  const startCalibration = useStartCalibration();
  const calibration = useCalibrationRun(runId);

  // Once a run completes, refresh the threshold card above it.
  useEffect(() => {
    if (calibration.run?.status === 'COMPLETED' && invalidatedFor.current !== runId) {
      invalidatedFor.current = runId;
      void queryClient.invalidateQueries({ queryKey: thresholdKeys.threshold(site) });
    }
  }, [calibration.run?.status, runId, site, queryClient]);

  // Re-calibrating starts a new run — show its card again.
  useEffect(() => {
    invalidatedFor.current = '';
  }, [runId]);

  const { threshold, isLoading, error } = thresholdQuery;
  const run = calibration.run;
  const runPct = run && run.totalArticles > 0
    ? Math.round((run.processedArticles / run.totalArticles) * 100)
    : 0;

  return (
    <div className="space-y-6">
      <Card
        title="Site quality threshold"
        subtitle="The EQ bar a client's drafts must clear — an overall score plus a floor per category. Calibration reads the blog as the client's own Cerberus app."
      >
        <div className="mb-4 max-w-md">
          <ClientPicker value={clientKey} onChange={(k) => { setClientKey(k); setRunId(''); }} />
        </div>
        {client && (
          <div>
            {isLoading ? (
              <Spinner label="Loading threshold…" />
            ) : error ? (
              <p className="text-sm text-danger">{error.message}</p>
            ) : !threshold ? (
              <div className="flex items-center gap-3">
                <p className="text-sm text-ink-soft">
                  No threshold has been calibrated for <span className="font-semibold">{site}</span> yet.
                </p>
                <GhostButton onClick={() => setConfirmCalibrate(true)}>Calibrate now</GhostButton>
              </div>
            ) : (
              <div>
                <div className="mb-5 grid grid-cols-2 gap-4 md:grid-cols-4">
                  <div className="rounded-lg border border-line bg-paper p-4">
                    <p className="mb-1 text-xs text-ink-faint">Overall bar</p>
                    <p className="text-2xl font-semibold text-ink">{threshold.overallThreshold.toFixed(1)}</p>
                  </div>
                  <div className="rounded-lg border border-line bg-paper p-4">
                    <p className="mb-1 text-xs text-ink-faint">Sample size</p>
                    <p className="text-2xl font-semibold text-ink">{threshold.sampleSize}</p>
                  </div>
                  <div className="rounded-lg border border-line bg-paper p-4">
                    <p className="mb-1 text-xs text-ink-faint">Calibrated</p>
                    <p className="pt-1.5 text-sm font-semibold text-ink">{formatDate(threshold.calibratedAt)}</p>
                  </div>
                  <div className="rounded-lg border border-line bg-paper p-4">
                    <p className="mb-1 text-xs text-ink-faint">Confidence</p>
                    <p className="pt-1.5 text-sm font-semibold">
                      {threshold.lowConfidence ? (
                        <span className="rounded-full bg-[#f5edd8] px-2 py-0.5 text-[11px] font-medium text-[#8a6d1d]">Low sample</span>
                      ) : (
                        <span className="rounded-full bg-accent-wash px-2 py-0.5 text-[11px] font-medium text-accent">Full</span>
                      )}
                    </p>
                  </div>
                </div>

                <h3 className="mb-3 text-sm font-bold text-ink">Category floors</h3>
                <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-3">
                  {CATEGORIES.map(({ key, label }) => (
                    <div key={key} className="flex items-center justify-between rounded-lg border border-line bg-paper px-4 py-3">
                      <span className="text-sm text-ink-soft">{label}</span>
                      <span className="text-sm font-semibold text-ink">{threshold.categoryFloors[key].toFixed(1)}</span>
                    </div>
                  ))}
                </div>

                <GhostButton onClick={() => setConfirmCalibrate(true)} disabled={startCalibration.isPending || run?.status === 'RUNNING'}>
                  <RefreshCw size={14} /> Re-calibrate
                </GhostButton>
                <ErrorNote message={startCalibration.error ? (startCalibration.error as Error).message : null} />
              </div>
            )}
          </div>
        )}
      </Card>

      {runId && (
        <Card
          title="Calibration run"
          subtitle={run ? `Started ${formatDate(run.startedAt)} · ${run.site}` : 'Checking run status…'}
          action={
            run ? (
              <span
                className={cn(
                  'rounded-full px-2 py-0.5 text-[11px] font-medium',
                  run.status === 'COMPLETED'
                    ? 'bg-accent-wash text-accent'
                    : run.status === 'FAILED'
                      ? 'bg-danger-wash text-danger'
                      : 'bg-accent/10 text-accent',
                )}
              >
                {run.status}
              </span>
            ) : undefined
          }
        >
          {!run && !calibration.isLoading ? (
            <div className="flex items-center gap-3">
              <p className="text-sm text-ink-soft">
                This run is no longer tracked upstream — the EQ server may have restarted (runs are kept in memory).
              </p>
              <GhostButton onClick={() => setConfirmCalibrate(true)}>Start again</GhostButton>
            </div>
          ) : run ? (
            <div>
              {run.status === 'RUNNING' && (
                <div className="mb-4">
                  <div className="mb-1.5 flex items-center justify-between text-xs text-ink-soft">
                    <span>
                      Scoring articles… {run.processedArticles}{run.totalArticles > 0 ? ` / ${run.totalArticles}` : ''} processed
                    </span>
                    {run.failedArticles > 0 && <span className="text-[#8a6d1d]">{run.failedArticles} failed</span>}
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-line/50">
                    <div
                      className="h-full rounded-full bg-accent transition-all duration-500"
                      style={{ width: `${runPct}%` }}
                    />
                  </div>
                </div>
              )}

              {run.status === 'FAILED' && (
                <p className="mb-4 text-sm text-danger">{run.error ?? 'Calibration failed.'}</p>
              )}

              {run.status === 'COMPLETED' && (
                <p className="mb-4 text-sm text-accent">
                  Calibration finished{run.threshold ? ` — overall bar ${run.threshold.overallThreshold.toFixed(1)}` : ''}
                  {run.failedArticles > 0 ? ` (${run.failedArticles} article${run.failedArticles === 1 ? '' : 's'} could not be scored)` : ''}.
                  The threshold card above has been refreshed.
                </p>
              )}

              {run.log.length > 0 && (
                <div className="max-h-72 overflow-y-auto rounded-lg border border-line bg-[#221b13] px-4 py-3">
                  {run.log.slice(-200).map((entry, i) => (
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
              )}
            </div>
          ) : (
            <Spinner label="Loading run…" />
          )}
        </Card>
      )}

      <ConfirmDialog
        open={confirmCalibrate}
        title={`Calibrate threshold for ${site}?`}
        body={
          <p>
            EQ scores a real sample of <span className="font-semibold">{site}&apos;s published articles</span>{' '}
            using the <span className="font-semibold">{clientKey}</span> client&apos;s own Cerberus app. The run
            happens <span className="font-semibold">in the background</span> — you can keep working and watch its
            progress and log below. It may take a few minutes.
          </p>
        }
        confirmLabel="Start calibration"
        busy={startCalibration.isPending}
        onCancel={() => setConfirmCalibrate(false)}
        onConfirm={() => {
          startCalibration.mutate(
            { site, clientKey },
            {
              onSuccess: (started) => {
                setRunId(started.runId);
                setConfirmCalibrate(false);
              },
            },
          );
        }}
      />
    </div>
  );
}
