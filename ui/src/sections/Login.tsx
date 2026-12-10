import { useState } from 'react';
import { Feather } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { ErrorNote, PrimaryButton } from '../components/ui';

export default function Login() {
  const { login, validating, authError } = useAuth();
  const [token, setToken] = useState('');

  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-md">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-accent text-white">
            <Feather size={22} />
          </div>
          <h1 className="font-serif text-3xl font-semibold tracking-tight">EQ</h1>
          <p className="mt-1 text-sm text-ink-soft">Editorial Quality — drafts in your writers' voices, scored against your bar.</p>
        </div>

        <form
          className="rounded-lg border border-line bg-panel p-6 shadow-[0_1px_2px_rgba(34,27,19,0.05)]"
          onSubmit={async (e) => {
            e.preventDefault();
            await login(token);
          }}
        >
          <label className="mb-1 block text-xs font-medium tracking-wide text-ink-soft uppercase" htmlFor="eq-token">
            Access token
          </label>
          <textarea
            id="eq-token"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            rows={4}
            spellCheck={false}
            autoComplete="off"
            placeholder="Paste a Cerberus access token…"
            className="w-full resize-none rounded-md border border-line bg-paper px-3 py-2 font-mono text-xs text-ink placeholder:text-ink-faint focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
          />
          <p className="mt-2 text-xs leading-relaxed text-ink-faint">
            The token is kept in this browser only and sent as a Bearer credential to the EQ API.
            It is validated before the workspace opens. Changing a client's settings needs an
            organization admin (the org:admin scope).
          </p>
          <PrimaryButton type="submit" disabled={validating} className="mt-4 w-full justify-center">
            {validating ? 'Checking token…' : 'Open workspace'}
          </PrimaryButton>
          <ErrorNote message={authError} />
        </form>
      </div>
    </div>
  );
}
