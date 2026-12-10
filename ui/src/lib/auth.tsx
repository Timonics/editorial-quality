import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { gqlFetch, GraphqlError } from './graphql';
import { LIST_CLIENTS_QUERY } from './operations';
import type { ListClientsData } from './operations';

const STORAGE_KEY = 'eqce.token';

interface AuthState {
  token: string | null;
  /** Set while the pasted token is being validated against the API. */
  validating: boolean;
  /** Validation failure message for the login screen. */
  authError: string | null;
  login: (token: string) => Promise<boolean>;
  logout: () => void;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem(STORAGE_KEY));
  const [validating, setValidating] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Drop a stored token the moment an API call proves it dead.
  useEffect(() => {
    function onUnauthorized() {
      localStorage.removeItem(STORAGE_KEY);
      setToken(null);
    }
    window.addEventListener('eq:unauthorized', onUnauthorized);
    return () => window.removeEventListener('eq:unauthorized', onUnauthorized);
  }, []);

  const login = useCallback(async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setAuthError('Paste a token first.');
      return false;
    }
    setValidating(true);
    setAuthError(null);
    try {
      // Cheapest authenticated query we have: listing client configs.
      await gqlFetch<ListClientsData>(trimmed, LIST_CLIENTS_QUERY);
      localStorage.setItem(STORAGE_KEY, trimmed);
      setToken(trimmed);
      return true;
    } catch (error) {
      setAuthError(
        error instanceof GraphqlError
          ? error.message
          : `Token check failed: ${(error as Error).message}`,
      );
      return false;
    } finally {
      setValidating(false);
    }
  }, []);

  const logout = useCallback(() => {
    localStorage.removeItem(STORAGE_KEY);
    setToken(null);
  }, []);

  return (
    <AuthContext.Provider value={{ token, validating, authError, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

/** Call from a query/mutation error handler; clears the session if the token is dead. */
export function handleAuthError(error: unknown): void {
  if (error instanceof GraphqlError && error.isAuthError) {
    window.dispatchEvent(new Event('eq:unauthorized'));
  }
}
