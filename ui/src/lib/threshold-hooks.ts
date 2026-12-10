import { useQuery, useMutation } from '@tanstack/react-query';
import { useAuth } from './auth';
import { gqlFetch } from './graphql';
import { CALIBRATION_RUN_QUERY, SITE_THRESHOLD_QUERY, START_CALIBRATION_MUTATION } from './threshold-operations';
import type { CalibrationRunData, SiteThresholdData, StartCalibrationData } from './threshold-operations';
import type { CalibrationRun, SiteThreshold } from './threshold-types';

export const thresholdKeys = {
  threshold: (site: string) => ['site-threshold', site] as const,
  calibrationRun: (runId: string) => ['calibration-run', runId] as const,
};

export function useSiteThreshold(site: string) {
  const { token } = useAuth();
  const enabled = !!site.trim();
  const query = useQuery({
    queryKey: thresholdKeys.threshold(site),
    queryFn: async () =>
      (await gqlFetch<SiteThresholdData>(token!, SITE_THRESHOLD_QUERY, { site })).siteThreshold,
    enabled,
    retry: false,
  });
  return {
    threshold: query.data ?? null,
    isLoading: enabled && query.isLoading,
    error: query.error as Error | null,
    refetch: () => query.refetch(),
  };
}

export function useStartCalibration() {
  const { token } = useAuth();
  return useMutation({
    mutationFn: async (input: { site: string; clientKey?: string }) => {
      const vars: Record<string, unknown> = { site: input.site };
      if (input.clientKey) vars.clientKey = input.clientKey;
      return (await gqlFetch<StartCalibrationData>(token!, START_CALIBRATION_MUTATION, vars))
        .startSiteThresholdCalibration;
    },
  });
}

/** Polls one calibration run while it is RUNNING (2s), then settles. */
export function useCalibrationRun(runId: string) {
  const { token } = useAuth();
  const enabled = !!runId.trim();
  const query = useQuery({
    queryKey: thresholdKeys.calibrationRun(runId),
    queryFn: async () =>
      (await gqlFetch<CalibrationRunData>(token!, CALIBRATION_RUN_QUERY, { runId })).thresholdCalibration,
    enabled,
    refetchInterval: (q) => (q.state.data?.status === 'RUNNING' ? 2000 : false),
    retry: false,
  });
  return { run: query.data ?? null, isLoading: enabled && query.isLoading };
}

export type { CalibrationRun, SiteThreshold };
