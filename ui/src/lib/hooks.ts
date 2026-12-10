import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useAuth, handleAuthError } from './auth';
import { gqlFetch } from './graphql';
import {
  LIST_CLIENTS_QUERY,
  SET_CLIENT_MUTATION,
  DELETE_CLIENT_MUTATION,
} from './operations';
import type { DeleteClientData, ListClientsData, SetClientData } from './operations';
import type { SetClientConfigInput } from './types';

export const queryKeys = {
  clients: ['clients'] as const,
};

export function useClients() {
  const { token } = useAuth();
  const query = useQuery({
    queryKey: queryKeys.clients,
    queryFn: async () => {
      const data = await gqlFetch<ListClientsData>(token!, LIST_CLIENTS_QUERY);
      return data.clientConfigs;
    },
    retry: false,
  });
  // A dead token mid-session should bounce back to the login screen.
  if (query.error) handleAuthError(query.error);
  return query;
}

export function useSaveClient() {
  const { token } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: SetClientConfigInput) => {
      const vars: Record<string, unknown> = { clientKey: input.clientKey };
      if (input.blogUuid !== undefined) vars.blogUuid = input.blogUuid;
      if (input.domain !== undefined) vars.domain = input.domain;
      if (input.llm !== undefined) vars.llm = input.llm;
      if (input.cerberusApp !== undefined) vars.cerberusApp = input.cerberusApp;
      const data = await gqlFetch<SetClientData>(token!, SET_CLIENT_MUTATION, vars);
      return data.setClientConfig;
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: queryKeys.clients }),
  });
}

export function useDeleteClient() {
  const { token } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (clientKey: string) => {
      await gqlFetch<DeleteClientData>(token!, DELETE_CLIENT_MUTATION, { clientKey });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: queryKeys.clients }),
  });
}
