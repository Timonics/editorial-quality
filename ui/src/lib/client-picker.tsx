import { useClients } from './hooks';
import type { ClientConfig } from './types';

/**
 * Client selector shared by the workbench sections. The standalone EQ UI has
 * no Calliope blog list of its own — the client config IS the context (its domain
 * is the site, its blogUuid scopes draft jobs and shipping).
 */
export function ClientPicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (clientKey: string) => void;
}) {
  const clientsQuery = useClients();
  const clients = clientsQuery.data ?? [];
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium tracking-wide text-ink-soft uppercase">Client *</span>
      {clientsQuery.isLoading ? (
        <p className="py-2 text-sm text-ink-soft">Loading clients…</p>
      ) : clients.length === 0 ? (
        <p className="py-2 text-sm text-ink-soft">
          No clients configured yet — create one on the Clients tab first.
        </p>
      ) : (
        <select value={value} onChange={(e) => onChange(e.target.value)} className="w-full max-w-md rounded-md border border-line bg-panel px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20">
          <option value="">Select a client…</option>
          {clients.map((c) => (
            <option key={c.clientKey} value={c.clientKey}>
              {c.clientKey} — {c.domain}
            </option>
          ))}
        </select>
      )}
    </label>
  );
}

export function useClientMap(): Map<string, ClientConfig> {
  const clientsQuery = useClients();
  return new Map((clientsQuery.data ?? []).map((c) => [c.clientKey, c]));
}
