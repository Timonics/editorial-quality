import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useAuth } from './auth';
import { gqlFetch } from './graphql';
import {
  WRITER_PERSONA_QUERY,
  WRITER_WEIGHTS_QUERY,
  WRITER_FEEDBACK_QUERY,
  RECALIBRATE_WEIGHTS_MUTATION,
} from './writer-operations';
import type {
  RecalibrateWeightsData,
  WriterFeedbackData,
  WriterPersonaData,
  WriterWeightsData,
} from './writer-operations';
import type { WriterCategoryWeights } from './writer-types';

export const writerKeys = {
  persona: (clientKey: string, writerSlug: string) => ['writer-persona', clientKey, writerSlug] as const,
  weights: (clientKey: string, writerSlug: string) => ['writer-weights', clientKey, writerSlug] as const,
  feedback: (clientKey: string, writerSlug: string) => ['writer-feedback', clientKey, writerSlug] as const,
};

export function useWriterPersona(clientKey: string, writerSlug: string) {
  const { token } = useAuth();
  const enabled = !!clientKey.trim() && !!writerSlug.trim();
  const query = useQuery({
    queryKey: writerKeys.persona(clientKey, writerSlug),
    queryFn: async () =>
      (await gqlFetch<WriterPersonaData>(token!, WRITER_PERSONA_QUERY, { clientKey, writerSlug }))
        .writerPersona,
    enabled,
    retry: false,
  });
  return { persona: query.data ?? null, isLoading: enabled && query.isLoading, error: query.error as Error | null };
}


/** Weights and feedback are kept per client blog, so both hooks take the client. */
export function useWriterWeights(clientKey: string, writerSlug: string) {
  const { token } = useAuth();
  const queryClient = useQueryClient();
  const enabled = !!clientKey.trim() && !!writerSlug.trim();
  const query = useQuery({
    queryKey: writerKeys.weights(clientKey, writerSlug),
    queryFn: async () =>
      (await gqlFetch<WriterWeightsData>(token!, WRITER_WEIGHTS_QUERY, { clientKey, writerSlug }))
        .writerCategoryWeights,
    enabled,
    retry: false,
  });
  const recalibrate = useMutation({
    mutationFn: async () =>
      (await gqlFetch<RecalibrateWeightsData>(token!, RECALIBRATE_WEIGHTS_MUTATION, { clientKey, writerSlug }))
        .recalibrateWriterWeights,
    onSuccess: (data: WriterCategoryWeights) =>
      queryClient.setQueryData(writerKeys.weights(clientKey, writerSlug), data),
  });
  return {
    weights: query.data ?? null,
    isLoading: enabled && query.isLoading,
    error: query.error as Error | null,
    recalibrate: () => recalibrate.mutateAsync(),
    isRecalibrating: recalibrate.isPending,
    recalibrateError: recalibrate.error as Error | null,
  };
}

export function useWriterFeedback(clientKey: string, writerSlug: string) {
  const { token } = useAuth();
  const enabled = !!clientKey.trim() && !!writerSlug.trim();
  const query = useQuery({
    queryKey: writerKeys.feedback(clientKey, writerSlug),
    queryFn: async () =>
      (await gqlFetch<WriterFeedbackData>(token!, WRITER_FEEDBACK_QUERY, { clientKey, writerSlug }))
        .writerFeedbackSummary,
    enabled,
    retry: false,
  });
  return { summary: query.data ?? null, isLoading: enabled && query.isLoading, error: query.error as Error | null };
}
