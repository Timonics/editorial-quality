interface GraphqlErrorEntry {
  message: string;
  extensions?: { code?: string; status?: number };
}

/** Cerberus auth codes (from @timonics/auth-guard) that mean the token itself is no good. */
const DEAD_TOKEN_CODES = new Set(['authorization.token.invalid', 'authorization.org.missing']);

export class GraphqlError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly graphqlErrors?: GraphqlErrorEntry[],
  ) {
    super(message);
    this.name = 'GraphqlError';
  }

  private get codes(): string[] {
    return (this.graphqlErrors ?? []).map((e) => e.extensions?.code ?? '');
  }

  /**
   * True when the session is dead (missing/expired/invalid token, or a token
   * with no organization) — the UI should bounce to login. A missing scope is
   * NOT a dead session: the token is fine, the user just may not do that.
   */
  get isAuthError(): boolean {
    if (this.status === 401) return true;
    return this.codes.some((c) => DEAD_TOKEN_CODES.has(c));
  }

  /** True when the action needs a scope the token lacks (e.g. org:admin to change a client). */
  get isScopeError(): boolean {
    return this.codes.includes('authorization.scope.missing');
  }
}

interface GraphqlResponse<T> {
  data?: T;
  errors?: GraphqlErrorEntry[];
}

export async function gqlFetch<T>(
  token: string,
  query: string,
  variables?: Record<string, unknown>,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch('/graphql', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ query, variables }),
    });
  } catch (error) {
    throw new GraphqlError(
      `Could not reach the EQ API (${(error as Error).message}). Is the server running?`,
      null,
    );
  }

  let body: GraphqlResponse<T> | null = null;
  try {
    body = (await res.json()) as GraphqlResponse<T>;
  } catch {
    /* non-JSON body handled below */
  }

  if (!body) {
    throw new GraphqlError(`EQ API answered HTTP ${res.status} with a non-JSON body.`, res.status);
  }
  if (body.errors?.length) {
    const first = body.errors.find((e) => e.extensions?.code?.startsWith('authorization.')) ?? body.errors[0];
    if (first.extensions?.code === 'authorization.scope.missing') {
      throw new GraphqlError(
        'Your account cannot do this: changing a client needs an organization admin (the org:admin scope).',
        res.status,
        body.errors,
      );
    }
    throw new GraphqlError(first.message, res.status, body.errors);
  }
  return body.data as T;
}
